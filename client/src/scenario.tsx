export function ScenarioBlocks({ text }: { text: string }) {
  const pattern = /(^|[。！？；;]\s*|\r?\n[ \t]*)((?:盤前|開盤(?:檢查)?|盤間|盤中|尾盤|收盤)(?:[ \t]*[（(]\d{1,2}:\d{2}[）)])?)[：:][ \t]*/g;
  const source = text.trim();
  const headings = Array.from(source.matchAll(pattern));
  const startOf = (match: RegExpMatchArray) => (match.index ?? 0) + (match[1]?.length ?? 0);
  const intro = source.slice(0, headings[0] ? startOf(headings[0]) : undefined).trim();

  return (
    <div className="report-scenario report-scenario-blocks">
      {intro && <div className="report-scenario-intro"><p>{intro}</p></div>}
      {headings.map((heading, index) => {
        const next = headings[index + 1];
        const body = source.slice((heading.index ?? 0) + heading[0].length, next ? startOf(next) : undefined).trim();
        return (
          <div className="report-scenario-row" key={startOf(heading)}>
            <h5>{heading[2]}</h5>
            {body && <p>{body}</p>}
          </div>
        );
      })}
    </div>
  );
}
