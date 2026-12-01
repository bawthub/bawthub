import { captureContentAnchor, contentAnchorTop } from './contentAnchor';

function previewAnchors(container: HTMLElement) {
  const results = [];
  for (const nested of [false, true]) {
    // Static markup only: simulate the tool and agent-container anchor contract.
    container.innerHTML = `<div ${nested ? 'data-scroll-anchor="agent" data-tool-expanded="true"' : ''}>
      <div data-scroll-anchor="tool" data-tool-expanded="false">
        <button aria-expanded="false" style="height:30px">Stable header</button>
        <pre style="height:160px;margin:0">Temporary preview</pre>
      </div>
    </div><div data-scroll-anchor="answer" style="height:500px">Answer below</div>`;
    container.scrollTop = 0;
    const header = captureContentAnchor(container)!;
    const headerTop = contentAnchorTop(container, header);
    container.scrollTop = 100;
    const below = captureContentAnchor(container)!;
    results.push({ name: `${nested ? 'nested' : 'plain'} preview cannot steal the answer anchor`, ok: below.key === 'answer' });
    container.querySelector('pre')!.remove();
    container.scrollTop = 0;
    results.push({ name: `${nested ? 'nested' : 'plain'} tool anchor is its stable header through collapse`,
      ok: header.key === 'tool' && contentAnchorTop(container, header) === headerTop });
  }
  return results;
}

export function runContentAnchorBrowserTests() {
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;top:0;left:0;height:200px;width:300px;overflow:auto;overflow-anchor:none';
  document.body.append(container);
  const answer = (key: string, text: string, alias?: string) => {
    const root = document.createElement('div');
    root.dataset.scrollAnchor = key;
    if (alias) root.dataset.scrollAnchorAlias = alias;
    const p = document.createElement('p');
    p.style.cssText = 'height:400px;margin:0';
    p.textContent = text;
    root.append(p);
    return root;
  };
  try {
    container.append(answer('first:text:0', 'First response', 'live:user:text:0'), answer('second:text:0', 'Second response', 'live:user:text:0'));
    container.scrollTop = 450;
    const second = captureContentAnchor(container)!;
    const captured = contentAnchorTop(container, second);
    const exact = second.key === 'second:text:0' && captured === container.children[1].getBoundingClientRect().top;
    container.replaceChildren(answer('live:user:text:0', 'Second response'));
    container.scrollTop = 50;
    const live = captureContentAnchor(container)!;
    container.replaceChildren(answer('first:text:0', 'First response', 'live:user:text:0'), answer('second:text:0', 'Second response', 'live:user:text:0'));
    const transferred = contentAnchorTop(container, live);
    const transfer = transferred === container.children[1].getBoundingClientRect().top && live.key === 'second:text:0';
    container.replaceChildren(answer('live:user:text:0', 'Identical response'));
    container.scrollTop = 50;
    const ambiguous = captureContentAnchor(container)!;
    container.replaceChildren(answer('first:text:0', 'Identical response', 'live:user:text:0'), answer('second:text:0', 'Identical response', 'live:user:text:0'));
    return [
      { name: 'shared-trigger reader resolves exact committed reply', ok: exact },
      { name: 'live alias transfers once to matching unique reply', ok: transfer },
      { name: 'ambiguous live aliases never jump to an arbitrary reply', ok: contentAnchorTop(container, ambiguous) === null },
      ...previewAnchors(container),
    ];
  } finally { container.remove(); }
}
