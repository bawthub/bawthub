import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import ts from "typescript";
import type { ReactElement } from "react";

const require = createRequire(import.meta.url);

function readTsx(path: string) {
  return ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function findNode(root: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (predicate(node)) found = node;
    else ts.forEachChild(node, visit);
  }
  visit(root);
  assert.ok(found, "expected production expression to exist");
  return found;
}

// Execute the production render callback with React's DEV JSX runtime: the
// classic createElement transform does not detect keys hidden in spreads.
// The callback also closes over `rows` (wide-desktop row layout), so inject it too.
for (const [compact, rows] of [[false, false], [true, false], [false, true]] as const) {
  test(`action tile callback passes key separately (compact=${compact}, rows=${rows})`, (t) => {
    const source = readTsx("./chat/StatusActionsPopover.tsx");
    const attribute = findNode(source, (node) => ts.isJsxAttribute(node)
      && node.name.getText(source) === "renderTile") as ts.JsxAttribute;
    assert.ok(attribute.initializer && ts.isJsxExpression(attribute.initializer));
    const expression = attribute.initializer.expression!;
    const compiled = ts.transpileModule(`export default ${expression.getText(source)}`, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSXDev, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const onClick = () => {};
    const config = { key: "voice", label: "Voice", toggle: true, active: true, onClick };
    const sortable = { setNodeRef: () => {}, isDragging: true, handleProps: { tabIndex: 0 } };
    const ActionTile = () => null;
    const exports: { default?: (key: string, state: typeof sortable) => ReactElement<Record<string, unknown>> | null } = {};
    const errors = t.mock.method(console, "error", () => {});
    new Function("require", "exports", "tileByKey", "ActionTile", "compact", "rows", compiled)(
      require, exports, new Map([[config.key, config]]), ActionTile, compact, rows,
    );
    const element = exports.default!("voice", sortable)!;
    assert.equal(element.key, config.key);
    assert.equal(element.type, ActionTile);
    assert.equal(element.props.onClick, onClick);
    assert.equal(element.props.label, "Voice");
    assert.equal(element.props.active, true);
    assert.equal(element.props.setNodeRef, sortable.setNodeRef);
    assert.equal(element.props.handleProps, sortable.handleProps);
    assert.equal(element.props.compact, compact);
    assert.equal(element.props.row, rows);
    assert.equal(exports.default!("missing", sortable), null);
    assert.equal(errors.mock.callCount(), 0, "React must not emit a key-spread warning");
  });
}

test("Live2D startup disables pointer interaction using supported options", () => {
  const source = readTsx("./avatar/pip/Live2DCanvas.tsx");
  const call = findNode(source, (node) => ts.isCallExpression(node)
    && node.expression.getText(source) === "Live2DModel.from") as ts.CallExpression;
  // The model JSON goes through modelSource() so registered VTube expression files load too.
  assert.equal(call.arguments[0].getText(source), "source");
  assert.ok(source.text.includes("const source = await modelSource(configRef.current);"));
  const options = Object.fromEntries((call.arguments[1] as ts.ObjectLiteralExpression).properties
    .map((p) => [p.name!.getText(source), (p as ts.PropertyAssignment).initializer.getText(source)]));
  // ticker: app.ticker keeps model updates under the app's FPS cap / hidden-tab pause.
  assert.deepEqual(options, { autoHitTest: "false", autoFocus: "false", autoUpdate: "true", ticker: "app.ticker" });
  assert.ok(!source.text.includes("registerTicker("), "must not drive models from PIXI.Ticker.shared");
});

test("Live2D load failures reach the error boundary", () => {
  const source = readTsx("./avatar/pip/Live2DCanvas.tsx");
  assert.equal(source.text.match(/setLoadError\(e instanceof Error/g)?.length, 2,
    "both library and model load failures must be surfaced");
  assert.ok(source.text.includes("if (loadError) throw loadError;"));
});
