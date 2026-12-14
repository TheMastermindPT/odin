# Lockerly

A shared parcel locker for an apartment building. A resident books a locker, gets a
code, and opens the door with it.

## What exists

One locker with a real electronic lock stands in the first building's hall. Its lock
opens over the local network (`src/lock.mjs`). Residents cannot use it yet: no booking
is stored anywhere and no code reaches a resident.

## Labels

Each door gets a printed metal label with its locker code. The building orders the
labels once, and the lock maker burns the same codes into the locks.
