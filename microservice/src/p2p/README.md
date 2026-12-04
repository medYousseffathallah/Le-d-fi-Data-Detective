# Peer-to-peer boundary

`joinSalle(roomId)` in `room.ts` starts an optional local-first room. Each room
has a Yjs document persisted in browser IndexedDB, with Yjs updates exchanged
directly through Trystero/WebRTC. `getMap()` and `getArray()` expose shared
collections without exposing the raw transport. `subscribe()` reports room
status and peer IDs; `close()` releases transport and persistence handles while
leaving the local data stored.

Trystero uses public Nostr relays (`relay.primal.net`, `nostr.data.haus`,
`relay.momostr.pink`, and `nostr.bitcoiner.social`) for peer discovery/signaling
only. They do not carry Yjs room data. `RoomOptions.relayUrls` can override the
defaults with credential-free WSS endpoints. Discovery and WebRTC can fail under
relay outages, network policies, or restrictive NATs, so the museum must not
depend on a room being connected.
