// puml-canvas-js ships as an ES module only, hence this file's syntax.
import { render as renderPuml } from 'puml-canvas-js';

// puml-canvas-js lays out and draws the diagram locally; nothing is sent to a
// PlantUML server. Links and images it emits stay in the sandbox, where the
// page's policy blocks any request.
export async function render(text, el, doc) {
  const page = el.appendChild(doc.createElement('div'));
  page.className = 'puml-page';
  page.setAttribute('data-page-number', '1');
  page.append(renderPuml(text));
}

export const CSS = '.content { padding: 20px; box-sizing: border-box; } .puml-page { display: inline-block; background: #fff; padding: 16px; box-shadow: 0 2px 10px #0005; }';
