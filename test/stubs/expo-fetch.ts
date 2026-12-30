export const contacted: string[] = [];
/** Lets a test lose a request before the Hub gets it, or its reply afterwards. */
export const net: { fault?: (url: string, init?: RequestInit) => "request" | "reply" | undefined } = {};
export const fetch = async (url: string, init?: RequestInit) => {
  contacted.push(url);
  const fault = net.fault?.(url, init);
  if (fault === "request") throw new TypeError("network request lost");
  const response = await globalThis.fetch(url, init);
  if (fault !== "reply") return response;
  await response.arrayBuffer();
  throw new TypeError("network reply lost");
};
