# Security Specification — Lost & Found Ledger

## 1. Data Invariants
1. Every document in `/lostItems/{itemId}` belongs strictly to a single authenticated custodian (`ownerId == request.auth.uid`) with a verified email (`request.auth.token.email_verified == true`).
2. Every newly created `LostItem` must start in `status == "보관중"` and use server-assigned `createdAt == request.time` and `updatedAt == request.time`.
3. Every `LostItem` can only transition once from `"보관중"` to `"반환 완료"`, updating only `['status', 'updatedAt']` while keeping `ownerId`, `createdAt`, `itemName`, `category`, and `foundLocation` immutable.
4. Once `status == "반환 완료"`, the record is terminally locked against further updates.
5. No arbitrary extra ("ghost") keys or oversized strings are permitted; `itemId` and `ownerId` must match `^[a-zA-Z0-9_\\-]+$` and stay within `<= 128` chars.

## 2. The "Dirty Dozen" Payloads (All Must Return PERMISSION_DENIED)
1. Unauthenticated read/list on `/lostItems`.
2. Unauthenticated create on `/lostItems/{itemId}`.
3. Create with `email_verified == false`.
4. Identity spoofing: create with `ownerId` set to another user's UID.
5. State shortcutting: create directly with `status: "반환 완료"`.
6. Shadow / Ghost field injection on create: adding `isAdmin: true` or `verified: true`.
7. Client timestamp tampering: create with client-supplied `createdAt` instead of `request.time`.
8. Resource poisoning: `itemName` exceeding 120 chars or `itemId` longer than 128 chars / invalid characters.
9. Cross-user read/list/update/delete by a different signed-in user.
10. Update attempting to modify immutable fields (`itemName`, `ownerId`, `createdAt`).
11. Update attempting to revert terminal state `"반환 완료"` back to `"보관중"`.
12. Blanket `list` query without `where('ownerId', '==', uid)`.
