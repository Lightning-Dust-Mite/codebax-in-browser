// The ONE page reload of the lazy chunk (CIB-27, ADR-0009 T-L3, founder decision D4). It is reachable only from the stale chip's
// Refresh button, and only for a trusted user click (staleChip.ts checks the event, boot.ts checks user activation). Nothing else
// ever reloads the page: no timer, no failure path, no automatic recovery.
//
// Keep the call below exactly as written and pass this function by reference: the lint gate admits one call of this exact shape.

export function reloadPage(): void {
  location.reload();
}
