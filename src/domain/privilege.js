// Internal exports carry a workspace privilege header. Counterparty copies do not.
export const PRIVILEGE_HEADER =
  "PRIVILEGED AND CONFIDENTIAL — Attorney-client communication and attorney work product. Internal use only. Do not forward.";

export function privilegeBanner() {
  return PRIVILEGE_HEADER;
}

export function privilegeMeta() {
  return {
    header: PRIVILEGE_HEADER,
    audience: "internal",
  };
}

export function csvWithPrivilege(csv) {
  const banner = `"${PRIVILEGE_HEADER.replaceAll('"', '""')}"`;
  return csv ? `${banner}\r\n${csv}` : banner;
}
