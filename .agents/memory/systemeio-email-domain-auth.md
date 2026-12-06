---
name: Systeme.io email-domain authentication
description: Preserve Systeme.io sender-domain authentication while managing DMARC aggregate reports.
---

Before removing or changing a DMARC reporting field (`rua`) on a domain authenticated in Systeme.io, compare the public DNS record with the exact DNS values shown in Systeme.io. Its current help guidance requires a DMARC TXT record and illustrates it with a `rua` value; removing `rua` may cause the domain to return to pending verification. To stop reports, prefer a dedicated reporting mailbox or a mailbox rule unless Systeme.io confirms that `rua` can be omitted.

**Why:** The authenticated domain became pending after its `rua` value was removed, and Systeme.io's official instructions show a DMARC record with `rua`.

**How to apply:** Check all required CNAMEs and the exact DMARC TXT value shown in Systeme.io before editing DNS; do not assume that a standards-valid DMARC record is accepted by the provider's verification workflow.
