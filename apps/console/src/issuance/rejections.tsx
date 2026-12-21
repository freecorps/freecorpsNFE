/** The authority's rejections of an issuance, NFS-e or NF-e, with the code when it sent one. */
export function Rejections({ items }: { items: Array<{ code: string | null; message: string }> }) {
  return items.length ? (
    <ul className="fiscal-rejections">
      {items.map((item, index) => (
        <li key={index}>
          {item.code && <code className="ui-mono">{item.code}</code>} {item.message}
        </li>
      ))}
    </ul>
  ) : null;
}
