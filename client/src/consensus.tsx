// 八法共識 — consensus analysis section on the Scores page (added
// 2026-12-12; shell in c70, full content in c78, item 18). Same frame
// as the Space version — the section carries id="consensus" so the
// 八法共識 anchor chip scrolls to it — but the tables land with the
// getConsensusAnalysis action in c78.

export function ConsensusSection() {
  return (
    <section className="card" id="consensus" aria-label="八法共識">
      <h2>八法共識</h2>
      <p className="sub">
        八種方法每日定案鎖定的方向投票（方法2 口訣除外、方法6 週頻另列）。
      </p>
      <p style={{ fontSize: 14 }}>
        八法共識分析準備中——將在第 18 項上線後顯示共識強度統計、每日共識時間軸與市況各法命中率。
      </p>
    </section>
  );
}
