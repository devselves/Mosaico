# Demo foods

Real items photographed on 2026-11-28 for the diet demo and for testing the scan path end to end. Images are resized and stripped of metadata. Values below are transcribed by eye from the photos unless a row says it was read by the tools.

## Demo item: 100PLUS Original, can, 325 ml

![100PLUS barcode side](images/food/food-06-100plus-can-barcode.jpg)

This is the item to hold up in the demo. Barcode `9556570105139`; the QR code below it links to `100plus.com.my`.

| Step | Result (2026-11-28) |
|---|---|
| Processor, barcode | `9556570105139` (EAN-13) and the QR link, in 0.9 s |
| Open Food Facts, barcode only | "Original Carbonated Isotonic Electrolyte Drink", 100 PLUS, 325 ml, 20 kcal per 100 ml (so about 65 kcal a can, by arithmetic; no per-serving figure is listed), sugars 4.9 g per 100 ml |
| Nutrition table | not on this side of the can; turn it for the label |
| Device camera | not tried yet |

The can says "Rehydrates, Re-energises and Refreshes" and that 5 servings give at least 300 kcal a day: marketing claims the app repeats only as what the can says.

## 1. Nescafé Original, can, 240 ml (packaged: barcode and label)

| Front | Back |
|---|---|
| ![Front](images/food/food-04-nescafe-can-front.jpg) | ![Label](images/food/food-05-nescafe-can-label.jpg) |

What the label says (transcribed):

| Per | 100 ml | Serving (240 ml) |
|---|---|---|
| Energy (kcal) | 37 | 89 |
| Energy (kJ) | 155 | 373 |
| Fat (g) | 0.8 | 1.9 |
| Protein (g) | 1.0 | 2.4 |
| Carbohydrate (g) | 6.1 | 14.6 |
| Total sugars (g) | 4.6 | 11.0 |
| of which sucrose (g) | 3.4 | 8.2 |
| of which lactose (g) | 1.2 | 2.9 |
| Sodium (mg) | 45 | 108 |

Also on the can: "Rendah Lemak" (low fat), "Minuman Kopi Susu" (milk coffee drink), the Ministry of Health "Pilihan Lebih Sihat / Healthier Choice" logo with the note that it compares products within the milk coffee drink category, and stevia extract in the ingredients. Barcode `9556001047175`.

What the tools read (2026-11-28):

| Step | Result |
|---|---|
| Processor, barcode (`server/processor.py`) | `9556001047175` (EAN-13), from both the 2000 px copy here and the original 3000×4000 photo, under 1 s |
| Processor, label table | 37 kcal per 100 ml and 89 per serving, serving 240 ml, consistent (37 × 2.4 ≈ 89). On the original photo OCR misread "89" as "₴9"; the kJ row (155, 373) filled it in and matched |
| Open Food Facts, barcode only | "Original Low Fat Milk Coffee Drink", Nescafé, 240 ml, 37 kcal per 100 ml, 88.8 per serving |
| Device camera | not tried yet: hold the can's barcode to the camera |

Demo notes: the barcode path is the dependable one; the label is the fallback when a product is not on Open Food Facts. The "Healthier Choice" logo is a claim for the claim checker to put in context (it is a comparison within a category, not a statement that the drink is healthy), and the app must not repeat it as "healthy".

## 2. Chicken rice, takeaway box (unpackaged: no barcode, no label)

| Top | Side (portion) |
|---|---|
| ![Top](images/food/food-01-chicken-rice-top.jpg) | ![Side](images/food/food-02-chicken-rice-side.jpg) |

Roast and fried chicken pieces on rice with lettuce and fried shallots, a bag of soup, a bag of dark soy sauce and a bag of chilli sauce. The side view shows the rice depth for a portion estimate.

## 3. Kuih and curry puffs, takeaway box (unpackaged)

![Kuih and curry puffs](images/food/food-03-kuih-and-curry-puffs.jpg)

Two pieces of a green layered kuih (it looks like kuih seri muka: pandan custard on glutinous rice) and two spiral curry puffs (karipap pusing).

## What unpackaged food needs

The scan path built so far (barcode, label, Open Food Facts) cannot handle items 2 and 3: they have no barcode and no label. Tried on this Mac on 2026-11-28, Apple Vision's on-device image classifier is too coarse for Malaysian food: the chicken rice came back as "food, lettuce" with "fried_chicken" at 0.10, and the kuih and curry puffs only as "tableware". Recognising these dishes needs a vision model such as Claude, which means sending the photo off the Mac, so it should be the owner's choice. This now exists: the processor's `POST /v1/food-photo` asks Claude through Claude Code on this Mac (no API key). On the chicken rice photo it answered "Nasi ayam goreng (fried chicken with white rice)", 550 to 850 kcal, medium confidence, in about 10 s. The kcal then come from a reference table of Malaysian dishes with its source shown, and a portion the person confirms, and the result is an estimate with a range, not a measurement. Tracked as its own issue.
