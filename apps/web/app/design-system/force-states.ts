const pseudo = /:(hover|active|focus-visible)(?![-\w])/g;
const prepared = new WeakSet<CSSStyleSheet>();

function prepare(rules: CSSRuleList) {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule && rule.selectorText.search(pseudo) >= 0) {
      rule.selectorText = rule.selectorText.replace(
        pseudo,
        (state, name) => `:is(${state}, [data-force~='${name}'], [data-force~='${name}'] *)`,
      );
    }
    if ('cssRules' in rule) prepare(rule.cssRules as CSSRuleList);
  }
}

export function prepareForcedStates() {
  for (const sheet of document.styleSheets) {
    if (prepared.has(sheet)) continue;
    prepared.add(sheet);
    prepare(sheet.cssRules);
  }
}
