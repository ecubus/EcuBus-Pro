// Element Plus rejects the message box promise on Cancel, Escape and backdrop clicks.
export function ignoreDialogDismissal(reason: unknown) {
  if (reason !== 'cancel' && reason !== 'close') throw reason
}
