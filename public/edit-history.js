// One history per open document in this editor. The OT stack contains inverse
// operations in the same UTF-16 coordinate space as the document on disk.
const histories = new WeakMap();
const groupedInput = new Set(['insertText', 'deleteContentBackward', 'deleteContentForward']);

function history(file) {
  let state = histories.get(file);
  if (!state) {
    state = {stack: new globalThis.ot.UndoManager(), inputType: null, lastEdit: 0};
    histories.set(file,state);
  }
  return state;
}

export function beginComposition(file) {
  const state = history(file);
  state.composing = true;
  state.composition = null;
  state.inputType = null;
}

export function finishComposition(file) {
  const state = histories.get(file);
  if (!state?.composing) return;
  if (state.composition && !state.composition.isNoop()) state.stack.add(state.composition);
  state.composition = null;
  state.composing = false;
}

export function recordEdit(file, operation, before, inputType) {
  const state = history(file);
  const inverse = operation.invert(before);
  if (state.composing) {
    state.composition = state.composition ? inverse.compose(state.composition) : inverse;
    return;
  }
  const now = performance.now();
  const previous = state.stack.undoStack.at(-1);
  const join = previous && groupedInput.has(inputType) && inputType === state.inputType &&
    now - state.lastEdit < 750 && inverse.shouldBeComposedWithInverted(previous);
  state.stack.add(inverse,join);
  state.inputType = inputType;
  state.lastEdit = now;
}

export function transformHistory(file, operation) {
  const state = histories.get(file);
  if (!state) return;
  state.stack.transform(operation);
  state.inputType = null;
}

export function resetHistory(file) {
  histories.delete(file);
}

export function canChangeHistory(file, redo) {
  const state = histories.get(file);
  return !!state && !state.composing && (redo ? state.stack.canRedo() : state.stack.canUndo());
}

// Return the operation for the ordinary collaborative write path. Redo is
// computed from what undo changes in the current, already-merged document.
export function historyEdit(file, redo = false) {
  const state = histories.get(file);
  if (!state || state.composing) return null;
  const stack = state.stack;
  if (!(redo ? stack.canRedo() : stack.canUndo())) return null;
  let operation;
  const take = entry => {
    stack.add(entry.invert(file.content));
    operation = entry;
  };
  if (redo) stack.performRedo(take);
  else stack.performUndo(take);
  state.inputType = null;
  return operation;
}
