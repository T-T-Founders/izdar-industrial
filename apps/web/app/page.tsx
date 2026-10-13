const capabilities = [
  { number: "01", name: "Import", description: "Historical exports from existing plant systems", state: "PLANNED" },
  { number: "02", name: "Validate", description: "Units, provenance, missing values and duplicates", state: "PLANNED" },
  { number: "03", name: "Review", description: "Traceable exceptions and reviewer decisions", state: "PLANNED" },
  { number: "04", name: "Evidence", description: "Reproducible documentation for an audit", state: "PLANNED" },
];

export default function Home() {
  return (
    <main className="shell">
      <header className="header">
        <div className="brand">
          <span className="symbol" aria-hidden="true">I.</span>
          <span>IZDAR <small>INDUSTRIAL</small></span>
        </div>
        <span className="environment">PRE-MVP · v0.1.0-alpha</span>
      </header>
      <section className="hero">
        <p className="eyebrow">INDUSTRIAL DATA ASSURANCE</p>
        <h1>Every number.<br /><em>Accounted for.</em></h1>
        <p className="lede">
          A traceable layer for industrial measurements, reporting inputs and supporting evidence.
          We are currently validating the workflow with potential industrial customers.
        </p>
        <div className="notice"><span className="dot" /> DEMO SHELL — no production data, integrations or regulatory calculations.</div>
      </section>
      <section className="modules" aria-label="Planned product workflow">
        <div className="section-heading"><span>WORKFLOW</span><span>FOUR FOUNDATIONS</span></div>
        <div className="grid">
          {capabilities.map((item) => (
            <article className="module" key={item.number}>
              <span className="index">{item.number}</span>
              <h2>{item.name}</h2>
              <p>{item.description}</p>
              <span className="planned">{item.state}</span>
            </article>
          ))}
        </div>
      </section>
      <footer>IZDAR INDUSTRIAL <span>EARLY RESEARCH PROTOTYPE · PRIVATE DEVELOPMENT</span></footer>
    </main>
  );
}
