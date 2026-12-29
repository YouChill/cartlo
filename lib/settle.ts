type Failure = { success: false; error?: string };

/** A server action that never rejects: network errors become a result. */
export async function settle<T extends { success: boolean; error?: string }>(
  action: Promise<T>,
): Promise<T | Failure> {
  try {
    return await action;
  } catch {
    return { success: false, error: 'Brak połączenia. Spróbuj ponownie.' };
  }
}
