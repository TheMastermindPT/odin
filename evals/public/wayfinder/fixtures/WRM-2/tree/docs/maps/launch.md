# Lockerly launch

Goal: residents get parcels without waiting at home.

## p1: Settle the locker codes

- **Outcome:** The form of a locker code is agreed with the lock maker, and the first lock hangs in the hall with its code and label.
- **Open decisions:** Letters, digits or both.
- **Effort:** unknown

## p2: Colour themes

- **Outcome:** The page components are shown in a light, a dark and a high-contrast theme in a gallery.
- **Open decisions:** The accent colour.
- **Effort:** unknown

## p3: Manager statistics

- **Outcome:** A statistics page shows charts from sample data.
- **Open decisions:** Which charts a manager wants.
- **Effort:** unknown

## p4: Six languages

- **Outcome:** Every text of the component gallery exists in six languages.
- **Open decisions:** Which six languages.
- **Effort:** unknown

## p5: Notification settings

- **Outcome:** A settings page stores which messages a person wants. No message is sent yet.
- **Open decisions:** Which channels to offer.
- **Effort:** unknown

## p6: Plugin interface

- **Outcome:** Other programs can register for locker events. No event is sent yet.
- **Open decisions:** How plugins are signed.
- **Effort:** unknown

## p7: Audit export

- **Outcome:** An empty audit log can be exported as a spreadsheet.
- **Open decisions:** How long to keep the log.
- **Effort:** unknown

## p8: Book a locker and open it

- **Outcome:** A resident books the locker in the hall on their phone, gets a code and opens the door with it.
- **Open decisions:** How long a booking lasts.
- **Effort:** unknown

## p9: Paid bookings

- **Outcome:** A resident pays for a booking longer than a day.
- **Open decisions:** Which payment provider.
- **Effort:** unknown

## p10: More buildings

- **Outcome:** A second building runs its own lockers.
- **Open decisions:** Who manages the buildings.
- **Effort:** unknown

```odin-map
{
  "schema_version": 1,
  "effort": "launch",
  "title": "Lockerly launch",
  "updated": "2026-03-02",
  "items": [
    {
      "id": "p1-codes",
      "title": "Agree the code form with the lock maker",
      "kind": "slice",
      "status": "todo",
      "depends_on": []
    },
    {
      "id": "p1",
      "title": "Settle the locker codes",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p1-codes"
      ]
    },
    {
      "id": "p2-themes",
      "title": "Theme the component gallery",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p1"
      ]
    },
    {
      "id": "p2",
      "title": "Colour themes",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p2-themes"
      ]
    },
    {
      "id": "p3-stats",
      "title": "Draw the charts from sample data",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p2"
      ]
    },
    {
      "id": "p3",
      "title": "Manager statistics",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p3-stats"
      ]
    },
    {
      "id": "p4-languages",
      "title": "Translate the gallery texts",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p3"
      ]
    },
    {
      "id": "p4",
      "title": "Six languages",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p4-languages"
      ]
    },
    {
      "id": "p5-settings",
      "title": "Store the message settings",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p4"
      ]
    },
    {
      "id": "p5",
      "title": "Notification settings",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p5-settings"
      ]
    },
    {
      "id": "p6-plugins",
      "title": "Define the plugin interface",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p5"
      ]
    },
    {
      "id": "p6",
      "title": "Plugin interface",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p6-plugins"
      ]
    },
    {
      "id": "p7-audit",
      "title": "Export the log format",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p6"
      ]
    },
    {
      "id": "p7",
      "title": "Audit export",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p7-audit"
      ]
    },
    {
      "id": "p8-book",
      "title": "Store a booking and show its code",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p7"
      ]
    },
    {
      "id": "p8-open",
      "title": "Open the door from the booking",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p7"
      ]
    },
    {
      "id": "p8",
      "title": "Book a locker and open it",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p8-book",
        "p8-open"
      ]
    },
    {
      "id": "p9-pay",
      "title": "Take a payment for a booking",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p8"
      ]
    },
    {
      "id": "p9",
      "title": "Paid bookings",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p9-pay"
      ]
    },
    {
      "id": "p10-buildings",
      "title": "Keep bookings per building",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p9"
      ]
    },
    {
      "id": "p10",
      "title": "More buildings",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p10-buildings"
      ]
    }
  ]
}
```
