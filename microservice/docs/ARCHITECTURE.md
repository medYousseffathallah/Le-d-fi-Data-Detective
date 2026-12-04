# ARCHITECTURE

## Pattern borrowed from top local-first / collaboration products
| Source | Architecture idea | How we apply it |
|---|---|---|
| Linear | In-memory object graph persisted to IndexedDB, instant offline-first writes | UI reads a local store derived from the Y.Doc; never waits on the network |
| Liveblocks | Typed shared structures (map/list/object) plus live presence | `Y.Map` memories, `Y.Array` chat, ephemeral presence channel; but no server of record |
| Yjs (tldraw, Excalidraw) | CRDT with compact binary updates | Send raw update bytes; merge without conflicts |
| Jazz | Signed, permissioned data on a local store | Per-author signatures; local mute list; optional room-owner key |
| Ditto | P2P sync as a product pattern | Justification for the AXOPEN pitch |

Our edge: Liveblocks-style multiplayer with Linear-style local-first, no server, EUR 0 bill.

## Data flow
Local write -> Y.Doc -> IndexedDB persistence -> Trystero `yjs` action -> peers -> `Y.applyUpdate(..., 'remote')`
-> view model filters (signature, size, rate limit, mute) -> UI.

Validation happens when reading into the view model, because CRDT merges apply
before we can veto them.

## Core skeleton
```ts
import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { joinRoom } from 'trystero'

export function joinSalle(salleId: string) {
  const doc = new Y.Doc()
  new IndexeddbPersistence(`musee-${salleId}`, doc)
  const room = joinRoom({ appId: 'ndi2026-musee' }, salleId)
  const [send, onRecv] = room.makeAction('yjs')
  doc.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== 'remote') send(u) })
  onRecv((u: Uint8Array) => Y.applyUpdate(doc, new Uint8Array(u), 'remote'))
  room.onPeerJoin((id) => send(Y.encodeStateAsUpdate(doc), id))
  return { doc, room, memories: doc.getMap('memories'), chat: doc.getArray('chat') }
}
```

## Data model
```ts
type Memory = {
  id: string; roomId: string; text: string;      // text max 280 chars
  authorPubKey: string; sig: string;             // sig over canonical JSON of {id, roomId, text, createdAt}
  createdAt: number; lastTouched: number;        // lastTouched is NOT signed (anyone can restore)
}
```
- `freshness = exp(-(now - lastTouched) / tau)`; clamp negative ages to 0 (clock skew).
- Below threshold (about 0.15) a memory is hidden, never deleted.
- Chat is signed the same way, capped at 500 entries.

## Trust model
- Identity: WebCrypto Ed25519 (ECDSA P-256 fallback), generated locally, exportable.
- Moderation is best-effort: local mute/block, per-key rate limit, optional room-owner hide events.
- Honest limits to document: persistence with no peers online, NAT/TURN failures, clock skew, spam.
