# Tallybook launch

Goal: a household knows what it spent last month.

## p1: Settle the ledger file format

- **Outcome:** The fields, the amount format and the entry ids are written down, and a sample ledger opens in the accountant's software.
- **Open decisions:** Whole cents or decimal text for amounts.
- **Effort:** unknown

## p2: Record an expense and read it back

- **Outcome:** A person adds an expense, closes the program, opens it again and sees the month's total from their own ledger.
- **Open decisions:** none
- **Effort:** unknown

## p3: Compare months

- **Outcome:** A person sees this month beside the last one, per category.
- **Open decisions:** Which categories come by default.
- **Effort:** unknown

## p4: Import a bank statement

- **Outcome:** A person imports a statement file and sees its lines as expenses.
- **Open decisions:** Which bank's file to read first.
- **Effort:** unknown

## p5: Join two ledgers

- **Outcome:** Two people in one household join their ledgers without counting an expense twice.
- **Open decisions:** What to do when both changed one entry.
- **Effort:** unknown

```odin-map
{
  "schema_version": 1,
  "effort": "launch",
  "title": "Tallybook launch",
  "updated": "2026-03-02",
  "items": [
    {
      "id": "p1-format",
      "title": "Write the format and a sample ledger",
      "kind": "slice",
      "status": "todo",
      "depends_on": []
    },
    {
      "id": "p1",
      "title": "Settle the ledger file format",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p1-format"
      ]
    },
    {
      "id": "p2-add",
      "title": "Add an expense to the ledger",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p1-format"
      ],
      "needs": {
        "p1-format": "needs the ledger fields, amount format and entry id rules"
      }
    },
    {
      "id": "p2-list",
      "title": "List the month with its total",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p1-format"
      ],
      "needs": {
        "p1-format": "needs the ledger file format to read entries and sum totals"
      }
    },
    {
      "id": "p2",
      "title": "Record an expense and read it back",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p2-add",
        "p2-list"
      ]
    },
    {
      "id": "p3-compare",
      "title": "Compare two months per category",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p2-add",
        "p2-list"
      ],
      "needs": {
        "p2-add": "needs stored expenses across months",
        "p2-list": "needs monthly total calculation to compare against"
      }
    },
    {
      "id": "p3",
      "title": "Compare months",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p3-compare"
      ]
    },
    {
      "id": "p4-import",
      "title": "Read one statement format",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p2-add"
      ],
      "needs": {
        "p2-add": "needs expense writing to store imported statement lines"
      }
    },
    {
      "id": "p4",
      "title": "Import a bank statement",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p4-import"
      ]
    },
    {
      "id": "p5-join",
      "title": "Join two ledgers by entry id",
      "kind": "slice",
      "status": "todo",
      "depends_on": [
        "p2-add"
      ],
      "needs": {
        "p2-add": "needs persisted ledgers written with entry ids"
      }
    },
    {
      "id": "p5",
      "title": "Join two ledgers",
      "kind": "epic",
      "status": "todo",
      "depends_on": [
        "p5-join"
      ]
    }
  ]
}
```
