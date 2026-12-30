/** The app's own Hub code, bundled once; each import is a separate device. */
export * from "../../../artifacts/ignis-app/lib/hub/registry";
export * from "../../../artifacts/ignis-app/lib/hub/session";
export * from "../../../artifacts/ignis-app/lib/hub/sync";
export { caseFetch, localizeForCase, registerHubCaseAccess, hubRoute } from "../../../artifacts/ignis-app/lib/hub/transport";
export { toPortable } from "../../../artifacts/ignis-app/lib/hub/portable";
export { writeBase } from "../../../artifacts/ignis-app/lib/hub/base";
export { findCasePhoto } from "../../../artifacts/ignis-app/lib/hub/files";
export { hubStatus } from "../../../artifacts/ignis-app/lib/hub/status";
export { documentDirectory } from "../stubs/file-system";
export { contacted, net } from "../stubs/expo-fetch";
export { sendUnsharedWork } from "../../../artifacts/ignis-app/lib/hub/publish";

import { hubClient } from "../../../artifacts/ignis-app/lib/hub/transport";
/** A publish whose reply is thrown away, as when the connection drops. */
export const sendRaw = async (hubKey: string, body: object) => { await (await hubClient(hubKey)).json("POST", "/api/cases/publish", body); };
export { nextToSend, afterStored } from "../../../artifacts/ignis-app/lib/durableSyncProtocol";
export { canonical } from "../../../artifacts/ignis-app/lib/hub/merge";
