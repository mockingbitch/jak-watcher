/**
 * Make the content of `root` equal to `html`, touching only what differs. Replacing innerHTML on every snapshot
 * destroyed the element under the mouse between press and release, so 14-38% of clicks never arrived, and it cost
 * ~10% of a CPU core. Elements with a data-key keep their identity when the list is reordered.
 */
function morph(root, html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  morphChildren(root, t.content);
}

function morphChildren(cur, next) {
  const keyOf = (n) => (n && n.nodeType === 1 ? n.getAttribute('data-key') : null);
  const wanted = new Set([...next.children].map(keyOf).filter(Boolean));
  const keyed = new Map();
  for (const c of [...cur.children]) {
    const k = keyOf(c);
    if (!k) continue;
    if (wanted.has(k)) keyed.set(k, c); else c.remove();   // first, so that the ones that stay need not move
  }
  let at = cur.firstChild;
  for (const n of [...next.childNodes]) {
    const k = keyOf(n);
    const match = k ? keyed.get(k) : at && !keyOf(at) && at.nodeName === n.nodeName ? at : null;
    if (!match) { cur.insertBefore(n, at); continue; }
    if (match === at) at = at.nextSibling; else cur.insertBefore(match, at);
    morphNode(match, n);
  }
  while (at) { const gone = at; at = at.nextSibling; gone.remove(); }
}

function morphNode(cur, next) {
  if (cur.isEqualNode(next)) return;
  if (cur.nodeType !== 1) { cur.data = next.data; return; }
  for (const a of [...cur.attributes]) if (!next.hasAttribute(a.name)) cur.removeAttribute(a.name);
  for (const a of next.attributes) if (cur.getAttribute(a.name) !== a.value) cur.setAttribute(a.name, a.value);
  morphChildren(cur, next);
}
