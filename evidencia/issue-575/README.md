# Evidência da issue 575

Landing compilada localmente (`bun run build`) antes e depois, servida com brotli por um servidor estático, em Chrome 158 sem cabeça. Base `35ca283`.

- `01-hero-desktop-antes-depois.png`: hero a 1440 × 900, 1,5 s depois do `load`. Antes à esquerda, depois à direita.
- `02-hero-desktop-25s-antes-depois.png`: o mesmo hero 25 s depois. Antes, a figura continua em ciclo. Depois, ela para no último quadro do terceiro ciclo.
- `03-hero-celular-antes-depois.png`: hero num Pixel 7 emulado.

Os números estão no corpo da PR.
