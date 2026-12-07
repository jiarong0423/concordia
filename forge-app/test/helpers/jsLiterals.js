/**
 * The string literals of a JavaScript file, each with the names of the calls it stands inside. A small reader, enough for
 * this project's own style: comments, quotes, template literals with ${} and regular expressions.
 */
const REGEX_MAY_FOLLOW = /(?:^|[(,=:[!&|?{};+\-*%<>~^}]|\b(?:return|typeof|case|of|in|new|delete|void|throw|else|do|await|yield))\s*$/;

export function literals(source) {
  const out = [];
  const stack = []; // open brackets: { ch, call } and template holes: { ch: '${' }
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let code = ''; // the code seen so far, without comments and literal contents, to tell division from a regex
  const calls = () => stack.map((s) => s.call).filter(Boolean);
  const step = () => { if (source[i] === '\n') { line += 1; lineStart = i + 1; } i += 1; };

  const template = () => { // from just after ` or after the } closing a hole
    const at = { line, before: source.slice(lineStart, i), calls: calls() };
    let text = '';
    while (i < source.length) {
      if (source[i] === '\\') { text += source[i + 1] ?? ''; step(); step(); continue; }
      if (source[i] === '`') { step(); out.push({ ...at, text }); code += '"'; return; }
      if (source[i] === '$' && source[i + 1] === '{') { step(); step(); stack.push({ ch: '${' }); out.push({ ...at, text }); code += '('; return; }
      text += source[i];
      step();
    }
  };

  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') { while (i < source.length && source[i] !== '\n') step(); continue; }
    if (c === '/' && next === '*') { step(); step(); while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) step(); step(); step(); continue; }
    if (c === "'" || c === '"') {
      const at = { line, before: source.slice(lineStart, i), calls: calls() };
      let text = '';
      step();
      while (i < source.length && source[i] !== c && source[i] !== '\n') { if (source[i] === '\\') { step(); } text += source[i]; step(); }
      step();
      out.push({ ...at, text });
      code += '"';
      continue;
    }
    if (c === '`') { step(); template(); continue; }
    if (c === '/' && REGEX_MAY_FOLLOW.test(code.slice(-20))) {
      let inClass = false;
      step();
      while (i < source.length && source[i] !== '\n') {
        if (source[i] === '\\') { step(); step(); continue; }
        if (source[i] === '[') inClass = true;
        if (source[i] === ']') inClass = false;
        if (source[i] === '/' && !inClass) { step(); break; }
        step();
      }
      code += '"';
      continue;
    }
    if (c === '(') { stack.push({ ch: '(', call: code.match(/([A-Za-z_$][\w$]*)\s*$/)?.[1] ?? null }); }
    else if (c === '[' || c === '{') stack.push({ ch: c });
    else if (c === ')' || c === ']') stack.pop();
    else if (c === '}') {
      const open = stack.pop();
      if (open?.ch === '${') { step(); template(); continue; }
    }
    code += c;
    step();
  }
  if (stack.length) throw new Error(`the reader lost track of the brackets (${stack.length} left open)`);
  return out;
}
