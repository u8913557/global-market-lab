import { useState, type ReactNode, Children } from "react";

type Pref = { order: string[]; hidden: string[] };
export function Dashboard({
  names,
  children,
  stamp,
}: {
  names: string[];
  children: ReactNode;
  stamp: string;
}) {
  const key = "today.cards.v1." + names.join(".");
  const initial = { order: names, hidden: [] };
  const [pref, change] = useState<Pref>(() => {
    try {
      const p = JSON.parse(localStorage.getItem(key) || "null") as Pref;
      if (
        Array.isArray(p?.order) &&
        Array.isArray(p.hidden) &&
        p.order.length === names.length &&
        names.every((n) => p.order.includes(n))
      )
        return p;
    } catch {}
    return initial;
  });
  function save(value: Pref) {
    change(value);
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }
  const nodes = Children.toArray(children);
  return (
    <>
      <details style={{ margin: "10px 0" }}>
        <summary style={{ cursor: "pointer" }}>自訂卡片　{stamp}</summary>
        {pref.order.map((n, i) => (
          <div
            key={n}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              margin: 6,
            }}
          >
            <label>
              <input
                type="checkbox"
                checked={!pref.hidden.includes(n)}
                onChange={(e) =>
                  save({
                    ...pref,
                    hidden: e.target.checked
                      ? pref.hidden.filter((v) => v !== n)
                      : [...pref.hidden, n],
                  })
                }
              />{" "}
              {n}
            </label>
            <button
              type="button"
              disabled={!i}
              className="refresh-btn"
              onClick={() => {
                const order = pref.order.filter((v) => v !== n);
                order.splice(i - 1, 0, n);
                save({ ...pref, order });
              }}
            >
              上移
            </button>
          </div>
        ))}
        <button
          type="button"
          className="refresh-btn"
          onClick={() => save(initial)}
        >
          恢復預設
        </button>
      </details>
      {pref.order
        .filter((n) => !pref.hidden.includes(n))
        .map((n) => nodes[names.indexOf(n)])}
    </>
  );
}
