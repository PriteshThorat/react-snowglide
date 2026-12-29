import "./App.css";
import { SnowEffect } from "snowfall-effect";

const App = () => (
  <main className="container">
    <div
      className="greeting"
      data-new-page-greeting-text
      data-new-page-greeting-spark
    >
      Let it snow
    </div>

    <SnowEffect theme="dark" />
    <div className="center-line" data-cds-part="composer-card"/>
  </main>
);

export default App;