// Offsets and OT retain/delete counts are UTF-16 code units in the original file.
export function mapRange(start, end, operation) {
  let input = 0, output = 0, first, last, point;
  for (const part of operation.ops ?? operation) {
    if (typeof part === 'string') {
      output += part.length;
      continue;
    }
    const next = input + Math.abs(part);
    if (part > 0) {
      const left = Math.max(input, start), right = Math.min(next, end);
      if (left < right) {
        first ??= output + left - input;
        last = output + right - input;
      }
    }
    if (point === undefined && input <= start && start < next) {
      point = output + (part > 0 ? start - input : 0);
    }
    if (part > 0) output += part;
    input = next;
  }
  if (first !== undefined) return {start:first, end:last, detached:false};
  point ??= output;
  return {start:point, end:point, detached:start !== end};
}
