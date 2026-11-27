// Text of the four sample PDFs in fixtures/documents, as unpdf 2.2.3 gives it
// (extractText, mergePages): one line per printed line, column gaps collapsed to one space,
// blank lines dropped. Generated once from the PDFs, so the tests run on the real layout.

export const INVOICE_V1 = `MERIDIAN OFFICE SUPPLIES LLC
482 Commerce Way, Suite 210
Eastport, CA 94702
INVOICE
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-10-14
Payment Terms: Net 30
Bill To:
Lomi Labs Inc.
900 Mission Street, Floor 5
San Francisco, CA 94103
Description Qty Unit Price Amount
----------------------------------------------------------------------
Standing desk, model SD-400 4 $589.00 $2,356.00
Ergonomic chair, model EC-220 4 $412.50 $1,650.00
Monitor arm, dual, model MA-2 6 $89.00 $534.00
Delivery and assembly 1 $275.00 $275.00
----------------------------------------------------------------------
Subtotal: $4,815.00
Sales Tax (8.625%): $415.29
Total Due: $5,230.29
Please reference the invoice number on all payments.
Payments by ACH to the account on file. A late fee of 1.5% per month
applies to balances outstanding past the due date.`;

export const INVOICE_V2 = `MERIDIAN OFFICE SUPPLIES LLC
482 Commerce Way, Suite 210
Eastport, CA 94702
INVOICE (REVISED)
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-11-13
Payment Terms: Net 60
Bill To:
Lomi Labs Inc.
900 Mission Street, Floor 5
San Francisco, CA 94103
Description Qty Unit Price Amount
----------------------------------------------------------------------
Standing desk, model SD-400 4 $589.00 $2,356.00
Ergonomic chair, model EC-220 6 $412.50 $2,475.00
Monitor arm, dual, model MA-2 6 $89.00 $534.00
Delivery and assembly 1 $275.00 $275.00
----------------------------------------------------------------------
Subtotal: $5,640.00
Sales Tax (8.625%): $486.45
Total Due: $6,126.45
This revised invoice supersedes the version issued on 2025-09-14 and
reflects two additional ergonomic chairs and updated payment terms.
Please reference the invoice number on all payments.
Payments by ACH to the account on file. A late fee of 1.5% per month
applies to balances outstanding past the due date.`;

export const LEASE = `RESIDENTIAL LEASE AGREEMENT (EXCERPT)
Premises: 1200 Harbor Street, Unit 4B, Eastport, CA 94701
1. PARTIES. This Lease Agreement is entered into between Harborview
Residential LP ("Landlord") and Dana Okafor ("Tenant").
2. TERM. The initial term of this Lease shall be twenty-four (24)
months, commencing on March 1, 2025 and ending on February 28, 2027,
unless terminated earlier in accordance with this Agreement.
3. RENT. Tenant shall pay Landlord monthly rent of $2,350.00, due on
the first day of each calendar month. Rent received after the fifth
day of the month is subject to a late charge of $75.00.
4. SECURITY DEPOSIT. Upon execution of this Agreement, Tenant shall
deposit with Landlord the sum of $3,525.00 as a security deposit,
to be held and disbursed in accordance with applicable law.
5. UTILITIES. Tenant is responsible for electricity, gas, and
internet service. Landlord pays for water, sewer, and refuse
collection.
6. OCCUPANCY. The Premises shall be occupied solely by Tenant and
one additional registered occupant. Subletting requires Landlord's
prior written consent.`;

export const MARKET_REPORT = `EASTPORT RENTAL MARKET REPORT (EXCERPT)
Prepared by Shoreline Market Analytics
Reporting Period: Q3 2025
Market Area: Eastport-Harborview Submarket
MARKET OVERVIEW
The Eastport-Harborview Submarket continued to tighten through the
third quarter. The overall vacancy rate declined to 4.2%, down from
4.9% in the prior quarter, driven by steady absorption of the two
projects delivered in late 2024 and no new completions this quarter.
Average asking rent for a one-bedroom unit reached $1,985 per month,
a year-over-year increase of 3.8%. Two-bedroom units averaged $2,540
per month over the same period. Concessions remain limited to
select lease-ups, with most stabilized properties offering none.
SUPPLY
No new units were delivered in Q3. One project of 96 units at
Dockside Commons remains under construction, with completion
expected in Q2 2026. No additional projects have broken ground
this year, suggesting constrained supply through at least 2027.
OUTLOOK
Shoreline Market Analytics expects vacancy to remain below 5%
through the next four quarters, with rent growth moderating toward
3% as affordability pressure builds at the upper end of the market.`;
