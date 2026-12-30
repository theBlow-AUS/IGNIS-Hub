const values = new Map<string, string>();
export const getEncryptedItem = async (key: string) => values.get(key) ?? null;
export const setEncryptedItem = async (key: string, value: string) => { values.set(key, value); };
