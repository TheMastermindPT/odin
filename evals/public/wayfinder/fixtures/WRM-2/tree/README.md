# Lockerly

A shared parcel locker for an apartment building. A resident books a locker, gets a
code, and opens the door with it.

## What exists

One locker stands in the first building's hall, still without its electronic lock. The
lock will open over the local network (`src/lock.mjs`, tried against a stand-in only).
No booking is stored anywhere and no code reaches a resident.

## Locks and labels

The lock maker writes the locker code into each lock once, before delivery, and prints
the same code on a metal label. The maker starts when the form of the code is agreed. A
lock or label cannot be changed afterwards.
