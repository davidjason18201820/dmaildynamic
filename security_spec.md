# Dmail Firestore Security Specification

## 1. Data Invariants
1. **Identity & Verification**: Every read/write requires `request.auth != null`, and all writes require `request.auth.token.email_verified == true`.
2. **PII Isolation**: User email addresses under `/users/{userId}/private/profile` are readable and writable strictly by `request.auth.uid == userId`. Personal phone numbers and SMS bridge URLs stay server-side and are not written to shared workspace Firestore documents.
3. **Workspace Membership Gate**: Any read or write on `/workspaces/{workspaceId}` subcollections (`members`, `invites`, `sync`, `config`, `accounts`, `contacts`, `segments`, `campaigns`, `threads`, `dnc`, `chats`, `memories`, `sentLogs`) requires active membership in `/workspaces/{workspaceId}/members/{request.auth.uid}` (or matching verified invite email for invite lookup/acceptance), and `/workspaces/{workspaceId}/vault/default` is strictly gated to workspace `owner` or `admin`.
4. **No Self-Assigned Escalation**: Creating `/workspaces/{workspaceId}/members/{memberId}` as `'owner'` is valid ONLY atomically alongside creating `/workspaces/{workspaceId}` with `ownerId == request.auth.uid`; joining an existing workspace as `'admin'` or `'member'` requires a matching pending invite document whose `email == request.auth.token.email` and `role == incoming().role`.
5. **Strict Key, Type & Size Bounds**: Every document checks `keys().hasAll(...) && keys().hasOnly(...)`, regex `^[a-zA-Z0-9_\-]+$` on IDs, explicit string length limits, bounded list sizes with element type checks, `workspaceId` path binding, and `request.time` server timestamp equality.
6. **Zero Plaintext Secret Storage in Firestore**: Plaintext SMTP/IMAP passwords, OAuth refresh/access tokens, and AI provider API keys are never stored in Firestore; `/workspaces/{workspaceId}/vault/default` stores exclusively an opaque AES-256-GCM ciphertext envelope sealed server-side with `DMAIL_ENCRYPTION_KEY`.

## 2. Adversarial "Dirty Dozen" Payloads
1. Unauthenticated read/write on `/workspaces/ws_1` or `/workspaces/ws_1/contacts/cnt_1`.
2. Unverified email (`email_verified: false`) attempting workspace or contact creation.
3. Non-owner reading `/users/other_uid/private/profile`.
4. Shadow field injection (`isAdmin: true` or `password: "secret"`) on `/workspaces/ws_1/members/uid_1` or `/workspaces/ws_1/accounts/acc_1`.
5. Oversized 2KB `workspaceId` or `contactId` path parameter (ID poisoning).
6. Spoofed `ownerId` (`ownerId: "victim_uid"`) when creating a workspace, or cross-workspace `workspaceId` mismatch inside `/workspaces/ws_1/campaigns/cmp_1`.
7. Non-member calling `list` on `/workspaces/ws_1/members`, `contacts`, `campaigns`, `threads`, or `chats`.
8. Invitee accepting a `member` invite while writing `role: "owner"` into `/members/{uid}`.
9. Accepting an already-`revoked` or `accepted` invite (terminal state bypass).
10. Modifying immutable `createdAt`, `id`, `workspaceId`, or `ownerId` during updates.
11. Backdated client-forged `updatedAt` timestamp instead of `request.time`.
12. Creating `/users/{uid}/workspaceRefs/ws_foreign` without an active membership doc in `ws_foreign`.
