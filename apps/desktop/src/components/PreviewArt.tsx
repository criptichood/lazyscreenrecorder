export function FakeAppArt({ variant = "rose" }: { variant?: string }) {
  return (
    <span className="fake-app" data-fake-app={variant}>
      <span className="fake-app-inner">
        <span className="fake-rail">
          <span />
          <span />
          <span />
          <span />
        </span>
        <span className="fake-main">
          <span className="fake-top">
            <span className="fake-search" />
            <span className="fake-avatar" />
          </span>
          <span className="fake-hero">
            <span className="fake-kicker" />
            <span className="fake-title" />
            <span className="fake-line" />
            <span className="fake-line short" />
            <span className="fake-cta" />
          </span>
          <span className="fake-grid">
            <span className="fake-card">
              <span className="fake-chart">
                <i style={{ "--h": "42%" } as React.CSSProperties} />
                <i style={{ "--h": "68%" } as React.CSSProperties} />
                <i style={{ "--h": "52%" } as React.CSSProperties} />
                <i style={{ "--h": "86%" } as React.CSSProperties} />
                <i style={{ "--h": "62%" } as React.CSSProperties} />
              </span>
            </span>
            <span className="fake-card">
              <span className="fake-lines">
                <span />
                <span />
                <span />
              </span>
              <span className="fake-donut" />
            </span>
          </span>
        </span>
      </span>
    </span>
  );
}
