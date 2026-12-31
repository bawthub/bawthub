// TASK-1964: keep DOM graphs out of Node assertion diff formatting. Syntactic,
// same-file provenance only: no project/type graph, module resolution or DOM execution.
import tseslint from "typescript-eslint";

const DIFF_METHODS = new Set(["equal", "deepEqual", "strictEqual", "deepStrictEqual"]);
const ASSERT_MODULES = new Set(["assert", "assert/strict", "node:assert", "node:assert/strict"]);
const NODE_METHODS = /^(querySelector|closest|getElementById|createElement|createElementNS|createTextNode|createDocumentFragment|(?:get|query|find)By\w+)$/;
const LIST_METHODS = /^(querySelectorAll|getElementsBy\w+|(?:get|query|find)AllBy\w+)$/;
const NODE_PROPERTIES = new Set(["activeElement", "body", "documentElement", "firstChild", "lastChild",
  "firstElementChild", "lastElementChild", "parentNode", "parentElement", "nextSibling", "previousSibling",
  "nextElementSibling", "previousElementSibling", "ownerDocument", "shadowRoot", "form"]);
const DOM_TYPE = /^(Node|Element|HTMLElement|HTML\w+Element|SVG\w*Element|Document|DocumentFragment|Text|Comment|ParentNode)$/;
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const unwrap = (node) => {
  while (node && ["ChainExpression", "TSAsExpression", "TSTypeAssertion", "TSNonNullExpression", "AwaitExpression"].includes(node.type)) {
    node = node.expression ?? node.argument;
  }
  return node;
};
const propertyName = (node) => node?.computed ? node.property?.value : node?.property?.name;
const keyName = (node) => node?.name ?? node?.value;
function domType(node) {
  if (!node) return null;
  if (node.type === "TSTypeAnnotation") return domType(node.typeAnnotation);
  if (node.type === "TSUnionType") return node.types.map(domType).find(Boolean);
  if (node.type === "TSArrayType") return domType(node.elementType) ? "nodes" : null;
  const name = node.typeName?.name;
  if (/^(NodeList|NodeListOf|HTMLCollection|HTMLCollectionOf)$/.test(name)) return "nodes";
  return DOM_TYPE.test(name) ? "node" : null;
}

const rule = {
  meta: { type: "problem", schema: [], messages: {
    domDiff: "Do not pass DOM values to Node assert diff methods. Use assert.ok(node === expected), an explicit absence boolean, or a scalar property; failed diffs can inspect the DOM/React graph.",
  } },
  create(context) {
    const source = context.sourceCode;
    function variable(node) {
      for (let scope = source.getScope(node); scope; scope = scope.upper) {
        if (scope.set.has(node.name)) return scope.set.get(node.name);
      }
      return null;
    }
    function imported(node) {
      if (node?.type !== "Identifier") return null;
      const specifier = variable(node)?.defs.find((def) => def.type === "ImportBinding")?.node;
      if (!ASSERT_MODULES.has(specifier?.parent?.source?.value)) return null;
      return specifier.type === "ImportSpecifier" ? keyName(specifier.imported) : "namespace";
    }
    function assertNamespace(node, seen = new Set()) {
      node = unwrap(node);
      if (!node || seen.has(node)) return false;
      seen = new Set(seen).add(node);
      if (node.type === "MemberExpression") return propertyName(node) === "strict" && assertNamespace(node.object, seen);
      if (node.type !== "Identifier") return false;
      if (["namespace", "strict"].includes(imported(node))) return true;
      return variable(node)?.defs.some((def) => def.node.id?.type === "Identifier" && assertNamespace(def.node.init, seen)) ?? false;
    }
    function assertDiff(node, seen = new Set()) {
      node = unwrap(node);
      if (!node || seen.has(node) || seen.size >= 64) return false;
      seen = new Set(seen).add(node);
      if (node.type === "MemberExpression") return DIFF_METHODS.has(propertyName(node)) && assertNamespace(node.object);
      if (node.type !== "Identifier") return false;
      if (DIFF_METHODS.has(imported(node))) return true;
      return variable(node)?.defs.some((def) => {
        const declaration = def.node;
        if (declaration.id?.type === "Identifier") return assertDiff(declaration.init, seen);
        // Resolve only direct, named properties bound from a known assert namespace.
        return declaration.id?.type === "ObjectPattern" && assertNamespace(declaration.init)
          && declaration.id.properties.some((prop) => prop.type === "Property" && !prop.computed
            && DIFF_METHODS.has(keyName(prop.key)) && prop.value.type === "Identifier" && prop.value.name === node.name);
      }) ?? false;
    }
    function returns(fn) {
      if (!FUNCTIONS.has(fn.type)) return [];
      if (fn.body.type !== "BlockStatement") return [fn.body];
      const result = [];
      function walk(node) {
        if (!node || FUNCTIONS.has(node.type)) return;
        if (node.type === "ReturnStatement") { if (node.argument) result.push(node.argument); return; }
        for (const key of source.visitorKeys[node.type] ?? []) {
          const children = node[key];
          for (const child of Array.isArray(children) ? children : [children]) walk(child);
        }
      }
      walk(fn.body);
      return result;
    }
    // Resolve local aliases and fixture-returned objects/functions, but stop cycles
    // and cap traversal. Unknown/imported helpers are deliberately not typechecked.
    function origins(node, seen = new Set()) {
      node = unwrap(node);
      if (!node || seen.has(node) || seen.size >= 64) return [];
      seen = new Set(seen).add(node);
      let next = [];
      if (node.type === "Identifier") {
        const binding = variable(node);
        next = (binding?.defs ?? []).flatMap((def) => {
          if (def.type === "FunctionName") return [def.node];
          return def.node.id?.type === "Identifier" && def.node.init ? [def.node.init] : [];
        });
        // Include simple reassignments as well as the initial declaration.
        next.push(...(binding?.references ?? []).filter((ref) => ref.isWrite() && ref.writeExpr).map((ref) => ref.writeExpr));
      } else if (node.type === "MemberExpression") {
        next = origins(node.object, seen).flatMap((object) => object.type === "ObjectExpression"
          ? object.properties.filter((prop) => prop.type === "Property" && keyName(prop.key) === propertyName(node)).map((prop) => prop.value) : []);
      } else if (node.type === "CallExpression") {
        next = origins(node.callee, seen).flatMap(returns);
      }
      return next.length ? [...new Set(next)].flatMap((value) => origins(value, seen)) : [node];
    }
    // Each value is resolved once: `state = { ...state }` written n times has n! orders.
    const kinds = new Map();
    function kind(node, seen = new Set()) {
      if (!node || seen.has(node)) return null;
      if (!kinds.has(node)) kinds.set(node, resolveKind(node, seen));
      return kinds.get(node);
    }
    function resolveKind(node, seen) {
      const annotated = domType(node.typeAnnotation);
      if (annotated) return annotated;
      node = unwrap(node);
      if (!node || seen.has(node)) return null;
      seen = new Set(seen).add(node);
      if (node.type === "Identifier") {
        const binding = variable(node);
        if (node.name === "document" && !binding?.defs.length) return "node";
        for (const def of binding?.defs ?? []) {
          const type = domType(def.name?.typeAnnotation) ?? domType(def.node.id?.typeAnnotation) ?? domType(def.node.init?.typeAnnotation);
          if (type) return type;
        }
      }
      if (node.type === "NewExpression" && DOM_TYPE.test(node.callee.name ?? propertyName(node.callee))) return "node";
      if (node.type === "MemberExpression") {
        const name = propertyName(node);
        if (name === "document" && ["window", "globalThis"].includes(node.object.name)) return "node";
        const objectKind = kind(node.object, seen);
        if (node.computed && typeof node.property.value === "number" && objectKind === "nodes") return "node";
        if (objectKind === "node" && NODE_PROPERTIES.has(name)) return "node";
        if (objectKind === "node" && ["children", "childNodes"].includes(name)) return "nodes";
      }
      if (node.type === "CallExpression") {
        const callee = unwrap(node.callee);
        const name = callee?.type === "Identifier" ? callee.name : propertyName(callee);
        if (NODE_METHODS.test(name)) return "node";
        if (LIST_METHODS.test(name)) return "nodes";
        if (callee?.type === "MemberExpression") {
          const collection = kind(callee.object, seen);
          if (collection === "nodes" && ["find", "at", "item"].includes(name)) return "node";
          if (collection === "nodes" && ["filter", "slice"].includes(name)) return "nodes";
          const from = name === "from" && callee.object.name === "Array" && kind(node.arguments[0], seen) === "nodes";
          if (from && !node.arguments[1]) return "nodes";
          if (from || (name === "map" && collection === "nodes")) {
            const mapper = from ? node.arguments[1] : node.arguments[0];
            return mapper && returns(mapper).some((value) => kind(value, seen)) ? "nodes" : null;
          }
        }
      }
      if (node.type === "ArrayExpression" && node.elements.some((value) => kind(value?.type === "SpreadElement" ? value.argument : value, seen))) return "nodes";
      if (node.type === "ObjectExpression" && node.properties.some((prop) => kind(prop.value ?? prop.argument, seen))) return "graph";
      if (node.type === "ConditionalExpression") return kind(node.consequent, seen) ?? kind(node.alternate, seen);
      if (node.type === "LogicalExpression") return node.operator === "&&"
        ? kind(node.right, seen) : kind(node.left, seen) ?? kind(node.right, seen);
      return origins(node).filter((value) => value !== node).map((value) => kind(value, seen)).find(Boolean) ?? null;
    }
    return { CallExpression(node) {
      if (assertDiff(node.callee) && node.arguments.slice(0, 2).some((argument) => kind(argument))) {
        context.report({ node, messageId: "domDiff" });
      }
    } };
  },
};

export const domAssertConfig = {
  name: "task-1964/dom-assert-diffs",
  files: ["src/**/*.test.{ts,tsx,mts}", "server/**/*.test.{ts,tsx,mts}"],
  languageOptions: { parser: tseslint.parser },
  plugins: { "test-safety": { rules: { "no-dom-assert-diff": rule } } },
  rules: { "test-safety/no-dom-assert-diff": "error" },
};
export default rule;
