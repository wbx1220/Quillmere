// Cache character offsets, never pixel coordinates. Resizing a pane can change
// every soft line break without changing a single character in the document.
const indices = new WeakMap();

export function indexText(element, value) {
  const nodes = [], starts = [0];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node, end = 0;
  while ((node = walker.nextNode())) {
    if (!node.length) continue;
    nodes.push({node, start:end});
    end += node.length;
  }
  for (let nl = value.indexOf('\n'); nl >= 0; nl = value.indexOf('\n', nl + 1)) starts.push(nl + 1);
  indices.set(element, {nodes, starts, length:value.length});
}

// Index of the last entry satisfying an ordered predicate, clamped to index 0.
function floorIndex(items, fits) {
  let low = 0, high = items.length;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(items[middle])) low = middle;
    else high = middle;
  }
  return low;
}

export function textGeometry(element = document.getElementById('highlight')) {
  const index = indices.get(element);
  if (!index?.nodes.length || !element.getClientRects().length) return null;
  const origin = element.getBoundingClientRect(), style = getComputedStyle(element);
  const lineHeight = parseFloat(style.lineHeight), padding = parseFloat(style.paddingTop);
  const range = document.createRange();
  const point = offset => {
    const pos = Math.max(0, Math.min(index.length, offset));
    const {node, start} = index.nodes[floorIndex(index.nodes, run => run.start <= pos)];
    const at = Math.min(node.length, pos - start);
    range.setStart(node, at);
    // Measuring the next glyph selects the downstream row at a soft break.
    range.setEnd(node, Math.min(node.length, at + 1));
    const rect = range.getClientRects()[0];
    if (!rect) return {x:0, y:padding, lineHeight};
    const middle = (rect.top + rect.bottom) / 2 - origin.top + element.scrollTop - padding;
    return {x:rect.left - origin.left + element.scrollLeft,
      y:padding + Math.max(0, Math.floor(middle / lineHeight)) * lineHeight, lineHeight};
  };
  return {point, starts:index.starts, lineHeight};
}

export function scrollToSource(source, pos, onlyIfHidden = false) {
  const point = textGeometry()?.point(pos);
  if (!point) return;
  if (!onlyIfHidden || point.y < source.scrollTop || point.y + point.lineHeight > source.scrollTop + source.clientHeight) {
    source.scrollTop = Math.max(0, point.y - 2 * point.lineHeight);
  }
  if (point.x < source.scrollLeft || point.x + 2 > source.scrollLeft + source.clientWidth) {
    source.scrollLeft = Math.max(0, point.x - source.clientWidth / 3);
  }
}

// Only insert labels for visible logical lines. A wrapped paragraph can
// occupy an entire viewport while the gutter correctly has no further labels.
export function drawLineNumbers(numbers, input, geometry) {
  if (!geometry) return;
  const {starts, point, lineHeight} = geometry, top = input.scrollTop;
  const first = floorIndex(starts, pos => point(pos).y <= top);
  const bottom = top + input.clientHeight;
  let labels = '';
  for (let i = first; i < starts.length; i++) {
    const y = point(starts[i]).y;
    if (y > bottom) break;
    if (y + lineHeight >= top) labels += '<span style="top:' + y + 'px">' + (i + 1) + '</span>';
  }
  if (numbers._labels !== labels) { numbers.innerHTML = labels; numbers._labels = labels; }
  numbers.style.transform = 'translateY(' + -top + 'px)';
}
