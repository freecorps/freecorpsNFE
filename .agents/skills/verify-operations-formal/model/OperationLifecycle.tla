--------------------------- MODULE OperationLifecycle ---------------------------
\* Lifecycle of one persisted operation (docs/plataforma/OPERATIONS.md): two workers, lease,
\* transport timeout, reconciliation, recovery sweep, pause and resume. Each mutation of
\* platform/convex is one atomic step; the executor or reconciler action is not, so sending,
\* the source applying the request and the answer are separate steps that interleave with
\* recovery, pauses and the other worker. Actions name the function they model; the table and
\* the hypotheses are in ../SKILL.md, and run with ../scripts/check.mjs.
EXTENDS Naturals, FiniteSets

CONSTANTS Workers, MaxAttempts, MaxRecoveries, HasReconciler, Adapter,
          RequireReconciliation, SourceDedup, ConsultBeforeResend, GuardAbandon

ASSUME Adapter \in {"generic", "issuance"}

Claimable == {"queued", "retry_wait", "reconciling"}
Terminal == {"succeeded", "failed"}
Pcs == {"idle", "begin", "act", "mark", "send", "wait", "record", "checkpoint", "publish"}
Replies == {"none", "success", "definitive", "transient", "uncertain", "absent"}

VARIABLES state, stage, gen, fence, leaseValid, uncertain, attempts, maxAttempts,
          recoveries, submissions,
          pc, tok, mode, req, reply, marked,
          inflight, landed, effects, nextReq,
          owed, blindSend, executedWhileOwed, resendWithoutConsult

opVars == <<state, stage, gen, fence, leaseValid, uncertain, attempts, maxAttempts,
            recoveries, submissions>>
wVars == <<pc, tok, mode, req, reply, marked>>
srcVars == <<inflight, landed, effects, nextReq>>
histVars == <<owed, blindSend, executedWhileOwed, resendWithoutConsult>>
vars == <<opVars, wVars, srcVars, histVars>>

Init ==
  /\ state = "queued" /\ stage = "ready" /\ gen = 1 /\ fence = 0 /\ leaseValid = FALSE
  /\ uncertain = FALSE /\ attempts = 0 /\ maxAttempts = MaxAttempts /\ recoveries = 0
  /\ submissions = 0
  /\ pc = [w \in Workers |-> "idle"] /\ tok = [w \in Workers |-> <<0, 0>>]
  /\ mode = [w \in Workers |-> "execute"] /\ req = [w \in Workers |-> 0]
  /\ reply = [w \in Workers |-> "none"] /\ marked = [w \in Workers |-> FALSE]
  /\ inflight = {} /\ landed = {} /\ effects = 0 /\ nextReq = 1
  /\ owed = FALSE /\ blindSend = FALSE /\ executedWhileOwed = FALSE
  /\ resendWithoutConsult = FALSE

\* activeClaim (lib/operationCore.ts): generation, fence, running and a live lease.
Active(w) == state = "running" /\ tok[w] = <<gen, fence>> /\ leaseValid

\* History, independent of the protocol's `uncertain`: an attempt left `calling` without an
\* answer that settles it, so a request may have reached the source.
LeavesCallingUnsettled == owed' = (owed \/ stage = "calling")

\* pauseOperation (lib/operationCore.ts): a pause during `calling` keeps the effect uncertain.
PauseOp ==
  /\ state' = "paused" /\ gen' = gen + 1 /\ leaseValid' = FALSE
  /\ uncertain' = (uncertain \/ stage = "calling")
  /\ UNCHANGED <<stage, fence, attempts, recoveries, submissions>>

\* retryOperation (lib/operationCore.ts), with `max` the attempt limit in force.
RetryOp(u, max) ==
  LET resume == stage \in {"response", "checkpoint"} IN
  IF recoveries >= MaxRecoveries THEN PauseOp
  ELSE IF ~resume /\ (attempts >= max \/ (u /\ ~HasReconciler)) THEN PauseOp
  ELSE /\ state' = IF u THEN "reconciling" ELSE "retry_wait"
       /\ gen' = gen + 1 /\ recoveries' = recoveries + 1 /\ leaseValid' = FALSE
       /\ stage' = IF resume THEN stage ELSE "ready"
       /\ uncertain' = u
       /\ UNCHANGED <<fence, attempts, submissions>>

Idle(w) == pc' = [pc EXCEPT ![w] = "idle"]
Goto(w, p) == pc' = [pc EXCEPT ![w] = p]
Answer(w, kind) == reply' = [reply EXCEPT ![w] = kind] /\ Goto(w, "record")

\* operations.claim and the start of operationWorker.run. Any idle worker may try at any time:
\* this over-approximates dispatch, the pool, a duplicated or late job and `nextAttemptAt`.
Claim(w) ==
  /\ pc[w] = "idle" /\ state \in Claimable
  /\ LET resume == stage \in {"response", "checkpoint"} IN
     IF ~resume /\ attempts >= maxAttempts
     THEN /\ PauseOp /\ UNCHANGED <<maxAttempts, wVars, srcVars, histVars>>
     ELSE /\ state' = "running" /\ fence' = fence + 1 /\ leaseValid' = TRUE
          /\ attempts' = attempts + (IF resume THEN 0 ELSE 1)
          /\ tok' = [tok EXCEPT ![w] = <<gen, fence + 1>>]
          /\ mode' = [mode EXCEPT ![w] = IF resume THEN "resume"
                                         ELSE IF uncertain THEN "reconcile" ELSE "execute"]
          /\ pc' = [pc EXCEPT ![w] = IF stage = "ready" THEN "begin"
                                     ELSE IF stage = "checkpoint" THEN "publish"
                                     ELSE "checkpoint"]
          /\ req' = [req EXCEPT ![w] = 0] /\ reply' = [reply EXCEPT ![w] = "none"]
          /\ marked' = [marked EXCEPT ![w] = FALSE]
          /\ executedWhileOwed' = (executedWhileOwed \/ (~resume /\ ~uncertain /\ owed))
          /\ UNCHANGED <<stage, gen, uncertain, maxAttempts, recoveries, submissions,
                         srcVars, owed, blindSend, resendWithoutConsult>>

\* operations.beginEffect: ready -> calling under the active claim.
BeginEffect(w) ==
  /\ pc[w] = "begin"
  /\ IF Active(w) /\ stage = "ready"
     THEN /\ stage' = "calling" /\ Goto(w, "act")
          /\ UNCHANGED <<state, gen, fence, leaseValid, uncertain, attempts, maxAttempts,
                         recoveries, submissions>>
     ELSE /\ Idle(w) /\ UNCHANGED opVars
  /\ UNCHANGED <<tok, mode, req, reply, marked, srcVars, histVars>>

\* The request leaves; the source may apply it now, later or never (Land).
Send(w) ==
  /\ pc[w] = "send"
  /\ inflight' = inflight \cup {nextReq} /\ nextReq' = nextReq + 1
  /\ req' = [req EXCEPT ![w] = nextReq]
  /\ blindSend' = (blindSend \/ (Adapter = "generic" /\ (inflight /= {} \/ effects > 0)))
  /\ Goto(w, "wait")
  /\ UNCHANGED <<opVars, tok, mode, reply, marked, landed, effects, owed, executedWhileOwed,
                 resendWithoutConsult>>

\* Executor or reconciler action (operationWorker.run calls one; never atomic with a mutation).
\* generic: the executor sends; the reconciler only consults (OPERATIONS.md, "absent").
\* issuance: issuanceWorker.runIssue, for both: with a submission persisted it consults the DPS
\* first and resends only after "not found"; markSubmitted persists before each send.
Act(w) ==
  /\ pc[w] = "act"
  /\ \/ /\ Adapter = "generic" /\ mode[w] = "execute" /\ Goto(w, "send")
        /\ UNCHANGED reply
     \/ /\ Adapter = "generic" /\ mode[w] = "reconcile"
        /\ IF ~HasReconciler
           THEN Idle(w) /\ UNCHANGED reply \* the worker returns; the watchdog keeps the doubt
           ELSE \/ effects > 0 /\ Answer(w, "success")
                \/ effects = 0 /\ Answer(w, "absent")
                \/ Answer(w, "uncertain")
                \/ Answer(w, "transient")
     \/ /\ Adapter = "issuance"
        /\ IF submissions = 0 \/ ~ConsultBeforeResend
           THEN Goto(w, "mark") /\ UNCHANGED reply
           ELSE \/ effects > 0 /\ Answer(w, "success")
                \* "absent" here records the 404 that allows this attempt to resend.
                \/ effects = 0 /\ Goto(w, "mark") /\ reply' = [reply EXCEPT ![w] = "absent"]
                \/ Answer(w, "uncertain")
  /\ UNCHANGED <<opVars, tok, mode, req, marked, srcVars, histVars>>

\* issuanceProcessing.markSubmitted: counts the submission under the claim, or "lost".
MarkSubmitted(w) ==
  /\ pc[w] = "mark"
  /\ IF Active(w)
     THEN /\ submissions' = submissions + 1 /\ Goto(w, "send") /\ UNCHANGED reply
          /\ resendWithoutConsult' =
               (resendWithoutConsult \/ (submissions > 0 /\ reply[w] /= "absent"))
          /\ UNCHANGED <<state, stage, gen, fence, leaseValid, uncertain, attempts,
                         maxAttempts, recoveries>>
     ELSE /\ Answer(w, "transient") /\ UNCHANGED <<opVars, resendWithoutConsult>> \* CHANGED
  /\ UNCHANGED <<tok, mode, req, marked, srcVars, owed, blindSend, executedWhileOwed>>

\* markEffectSent, from certificateUse.complete: the request may have left.
MarkEffect(w) ==
  /\ pc[w] = "wait" /\ ~marked[w] /\ Active(w)
  /\ marked' = [marked EXCEPT ![w] = TRUE]
  /\ UNCHANGED <<opVars, pc, tok, mode, req, reply, srcVars, histVars>>

Land(r) ==
  /\ r \in inflight
  /\ inflight' = inflight \ {r} /\ landed' = landed \cup {r}
  /\ effects' = IF SourceDedup /\ effects > 0 THEN effects ELSE effects + 1
  /\ UNCHANGED <<opVars, wVars, nextReq, histVars>>

\* What the adapter answers about the request it sent. A generic `transient` is the adapter
\* proving the request never reached the source; the issuance maps 429, 5xx, 401 and 403 to
\* `transient` (fiscal-nfse nacional.ts), which proves nothing, so its request stays in flight.
Respond(w) ==
  /\ pc[w] = "wait"
  /\ LET r == req[w] IN
     \/ /\ r \in landed /\ Answer(w, "success") /\ UNCHANGED inflight
     \/ /\ r \in inflight /\ Answer(w, "definitive") /\ inflight' = inflight \ {r}
     \/ /\ Adapter = "generic" /\ r \in inflight /\ Answer(w, "transient")
        /\ inflight' = inflight \ {r}
     \/ /\ Adapter = "issuance" /\ Answer(w, "transient") /\ UNCHANGED inflight
     \/ /\ Answer(w, "uncertain") /\ UNCHANGED inflight
  /\ UNCHANGED <<opVars, tok, mode, req, marked, landed, effects, nextReq, histVars>>

\* operations.recordOutcome.
RecordOutcome(w) ==
  /\ pc[w] = "record"
  /\ IF Active(w) /\ stage = "calling"
     THEN CASE reply[w] = "success" ->
                 /\ stage' = "response" /\ uncertain' = FALSE /\ owed' = FALSE
                 /\ Goto(w, "checkpoint")
                 /\ UNCHANGED <<state, gen, fence, leaseValid, attempts, maxAttempts,
                                recoveries, submissions>>
            [] reply[w] = "definitive" ->
                 /\ state' = "failed" /\ leaseValid' = FALSE /\ uncertain' = FALSE
                 /\ owed' = FALSE /\ Idle(w)
                 /\ UNCHANGED <<stage, gen, fence, attempts, maxAttempts, recoveries,
                                submissions>>
            [] reply[w] = "absent" /\ ~uncertain ->
                 Idle(w) /\ UNCHANGED <<opVars, owed>> \* deny("INVALID_RECONCILIATION")
            [] reply[w] = "transient" ->
                 /\ RetryOp(uncertain, maxAttempts) /\ Idle(w)
                 /\ UNCHANGED <<maxAttempts, owed>>
            [] reply[w] \in {"absent", "uncertain"} ->
                 /\ RetryOp(TRUE, maxAttempts) /\ Idle(w) /\ owed' = TRUE
                 /\ UNCHANGED maxAttempts
     ELSE /\ Idle(w) /\ UNCHANGED <<opVars, owed>>
  /\ UNCHANGED <<tok, mode, req, reply, marked, srcVars, blindSend, executedWhileOwed,
                 resendWithoutConsult>>

\* abandonBeforeEffect: the domain gives up before its request. GuardAbandon is the
\* `effectAt` refusal; without it, an attempt whose request may have left can rewind. The
\* issuance abandons through pauseRevoked, uncertain when an earlier submission exists.
Abandon(w) ==
  /\ \/ pc[w] \in {"act", "mark"}
     \/ ~GuardAbandon /\ pc[w] = "wait" /\ marked[w]
  /\ Active(w) /\ stage \in {"ready", "calling"}
  /\ state' = "paused" /\ gen' = gen + 1 /\ leaseValid' = FALSE /\ stage' = "ready"
  /\ uncertain' = (uncertain \/ (Adapter = "issuance" /\ submissions > 0))
  /\ UNCHANGED <<fence, attempts, maxAttempts, recoveries, submissions>>
  /\ Idle(w) /\ UNCHANGED <<tok, mode, req, reply, marked, srcVars, histVars>>

\* operations.checkpoint and operations.publish.
Checkpoint(w) ==
  /\ pc[w] = "checkpoint"
  /\ IF Active(w) /\ stage = "response"
     THEN /\ stage' = "checkpoint" /\ Goto(w, "publish")
          /\ UNCHANGED <<state, gen, fence, leaseValid, uncertain, attempts, maxAttempts,
                         recoveries, submissions>>
     ELSE /\ Idle(w) /\ UNCHANGED opVars
  /\ UNCHANGED <<tok, mode, req, reply, marked, srcVars, histVars>>

Publish(w) ==
  /\ pc[w] = "publish"
  /\ IF Active(w) /\ stage = "checkpoint"
     THEN /\ state' = "succeeded" /\ leaseValid' = FALSE
          /\ UNCHANGED <<stage, gen, fence, uncertain, attempts, maxAttempts, recoveries,
                         submissions>>
     ELSE UNCHANGED opVars
  /\ Idle(w) /\ UNCHANGED <<tok, mode, req, reply, marked, srcVars, histVars>>

\* The worker's action throws or vanishes at any point; a request already sent stays in flight.
Crash(w) ==
  /\ pc[w] /= "idle"
  /\ Idle(w) /\ UNCHANGED <<opVars, tok, mode, req, reply, marked, srcVars, histVars>>

LeaseExpire ==
  /\ state = "running" /\ leaseValid
  /\ leaseValid' = FALSE
  /\ UNCHANGED <<state, stage, gen, fence, uncertain, attempts, maxAttempts, recoveries,
                 submissions, wVars, srcVars, histVars>>

\* recover (operations.ts), reached by recoverOne, the recoverBatch sweep and onComplete:
\* a running attempt past its lease, or a waiting one whose pool job finished or never existed.
\* RequireReconciliation = FALSE models losing `|| op.stage === "calling"` here, and only here.
Recover ==
  /\ \/ state = "running" /\ ~leaseValid
     \/ state \in Claimable
  /\ RetryOp(uncertain \/ (RequireReconciliation /\ stage = "calling"), maxAttempts)
  /\ LeavesCallingUnsettled
  /\ UNCHANGED <<maxAttempts, wVars, srcVars, blindSend, executedWhileOwed,
                 resendWithoutConsult>>

\* controlOperation pause, and the pauses for lost access, certificate or gate.
Pause ==
  /\ state \notin Terminal \cup {"paused"}
  /\ PauseOp /\ LeavesCallingUnsettled
  /\ UNCHANGED <<maxAttempts, wVars, srcVars, blindSend, executedWhileOwed,
                 resendWithoutConsult>>

Exhausted == attempts >= maxAttempts /\ stage \notin {"response", "checkpoint"}
CanResume ==
  /\ state = "paused" /\ recoveries < MaxRecoveries
  /\ ~(uncertain /\ ~HasReconciler)
  /\ ~(Exhausted /\ ~uncertain)

\* controlOperation retry; past the limit, an uncertain operation gets one reconciliation.
Resume ==
  /\ CanResume
  /\ IF Exhausted
     THEN /\ maxAttempts' = attempts + 1 /\ RetryOp(TRUE, attempts + 1)
     ELSE /\ RetryOp(uncertain, maxAttempts) /\ UNCHANGED maxAttempts
  /\ UNCHANGED <<wVars, srcVars, histVars>>

\* Valid end: no worker step, nothing in flight, and a terminal state or a pause that only
\* a person's decision ends.
Done ==
  /\ \A w \in Workers : pc[w] = "idle"
  /\ inflight = {}
  /\ state \in Terminal \/ (state = "paused" /\ ~CanResume)
  /\ UNCHANGED vars

Next ==
  \/ \E w \in Workers :
       \/ Claim(w) \/ BeginEffect(w) \/ Act(w) \/ MarkSubmitted(w) \/ Send(w)
       \/ MarkEffect(w) \/ Respond(w) \/ RecordOutcome(w) \/ Abandon(w)
       \/ Checkpoint(w) \/ Publish(w) \/ Crash(w)
  \/ \E r \in inflight : Land(r)
  \/ LeaseExpire \/ Recover \/ Pause \/ Resume \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ state \in Claimable \cup Terminal \cup {"running", "paused"}
  /\ stage \in {"ready", "calling", "response", "checkpoint"}
  /\ pc \in [Workers -> Pcs] /\ reply \in [Workers -> Replies]
  /\ attempts <= maxAttempts /\ recoveries <= MaxRecoveries

AtMostOneEffect == effects <= 1
NoBlindExecute == ~blindSend
NoExecuteWhileOwed == ~executedWhileOwed
NoResendWithoutConsult == ~resendWithoutConsult
SucceededHasEffect == state = "succeeded" => effects >= 1
TerminalIsFinal == [][(state \in Terminal) => (state' = state)]_vars

\* Reachability witnesses: each must be violated, or the model never reaches the case.
NoSuccessByReconciliation ==
  ~(state = "succeeded" /\ \E w \in Workers : mode[w] = "reconcile" /\ tok[w] = <<gen, fence>>)
NoManualReconciliation == maxAttempts = MaxAttempts
=============================================================================
