/** The message of a network failure, never empty. */
export function causeMessage(error: unknown): string {
  // Trying several addresses (`localhost`) fails with an AggregateError that has no message.
  if (error instanceof AggregateError && error.message === '') {
    return causeMessage(error.errors[0]);
  }
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.message.trim() || error.name;
}
