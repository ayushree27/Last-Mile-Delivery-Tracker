# System Design: Last-Mile Delivery Tracker

This document describes the architectural design and core algorithm implementation details for the Last-Mile Delivery Tracker platform.

---

## 1. Zone Detection Approach

To determine the pickup and drop zones without relying on external geocoding APIs (which introduce pricing, latency, and reliability risks), the platform implements an **administrative area mapping system**. 

- **Data Model**: The schema contains `zones` (logical groupings, e.g., "Zone A - North Uptown", "Zone B - South Downtown") and `areas` (mapping unique ZIP codes or city sectors to a parent zone). Each area record also stores coordinate centroids (latitude and longitude) representing the geographic center of that area.
- **Resolution Flow**:
  1. During order placement, the user selects or inputs the `pickup_zip` and `drop_zip`.
  2. The system queries the database to look up the respective areas: `pickupArea = SELECT * FROM areas WHERE zip_code = pickup_zip` and `dropArea = SELECT * FROM areas WHERE zip_code = drop_zip`.
  3. If `pickupArea.zone_id === dropArea.zone_id`, the system classifies the trip as **Intra-zone** (same logical zone).
  4. If `pickupArea.zone_id !== dropArea.zone_id`, the system classifies the trip as **Inter-zone** (different logical zones).
  This administrative mapping is fully admin-configurable via the `/api/admin/areas` and `/api/admin/zones` endpoints.

---

## 2. Rate Calculation Engine

The Rate Calculation Engine ensures dynamic, transparent, and configuration-driven billing without hardcoded pricing coefficients.

- **Pricing Formula**:
  $$\text{Chargeable Weight} = \max\left(\text{Actual Weight (kg)}, \frac{\text{Length} \times \text{Width} \times \text{Height (cm)}}{5000}\right)$$
  $$\text{Weight Charge} = \max\left(0, \text{Chargeable Weight} - \text{Base Weight}\right) \times \text{Per-Kg Excess Rate}$$
  $$\text{Total Delivery Charge} = \text{Base Rate} + \text{Weight Charge} + \text{COD Surcharge}$$

- **Execution Flow**:
  1. Compute the **volumetric weight** using the industry standard divisor ($5000$).
  2. Take the maximum between actual weight and volumetric weight to find the **chargeable weight**.
  3. Determine the zone scope (Intra vs. Inter-zone) as described in the Zone Detection section.
  4. Query the `rate_cards` table for the matching combination of `order_type` (B2B/B2C) and `is_inter_zone` (0/1).
  5. Fetch pricing metrics: `base_weight`, `base_rate`, `per_kg_excess_rate`, and `cod_surcharge` (only added if the payment type is `'COD'`).
  6. Return a comprehensive breakdown (base, excess weight, volumetric details, and total fees) to the user before they submit the order.

---

## 3. Auto-Assignment Logic

The auto-assignment algorithm matches pending deliveries with the nearest available agent to minimize travel times.

- **Availability Modeling**: Each agent has a status (`available`, `busy`, `offline`) and simulated coordinates (`current_latitude`, `current_longitude`). When an order is placed or rescheduled, the system automatically checks for available agents.
- **Euclidean Distance Model**: Using the pickup zip code's coordinate centroid $(x_{\text{pickup}}, y_{\text{pickup}})$ and each available agent's live GPS coordinates $(x_{\text{agent}}, y_{\text{agent}})$, the system calculates the straight-line distance:
  $$\text{Distance} = \sqrt{(x_{\text{agent}} - x_{\text{pickup}})^2 + (y_{\text{agent}} - y_{\text{pickup}})^2}$$
- **Assignment Steps**:
  1. Query all agents with role `'agent'` and status `'available'`.
  2. For each agent, compute the distance to the pickup coordinate centroid.
  3. Sort the list and select the agent with the minimum distance metric.
  4. Mark the agent's status as `'busy'`, assign their ID to the order, update the order status to `'Pending Assignment'`, and write to `order_history`.
  5. If no agents are available, the order remains in `'Pending Assignment'` without an assigned agent, allowing manual assignment or auto-retry once an agent becomes online.

---

## 4. Failed Delivery and Rescheduling Flow

Logistics operations require robust exception handling when deliveries cannot be completed.

```mermaid
graph TD
  A[Agent attempts delivery] --> B{Delivery fails?}
  B -- No --> C[Mark Delivered]
  B -- Yes --> D[Flag Order as Failed]
  D --> E[Save Failure Reason]
  D --> F[Release Agent to Available]
  D --> G[Notify Customer via Email/SMS]
  G --> H[Customer selects new date]
  H --> I[Change status to Rescheduled]
  I --> J[Unassign previous Agent]
  I --> K[Trigger Auto-Assignment for new date]
```

- **Failure Capture**: If an agent changes status to `Failed`, they must provide a reason. The order status changes to `'Failed'`. The agent's status transitions back to `'available'` so they can receive other orders.
- **Rescheduling**: The customer is notified and logs in to reschedule the order. They select a new date. Upon submission, the order's status transitions to `'Rescheduled'`, clearing any previous agent ID and failure reason.
- **Reassignment**: The auto-assignment engine is re-run for the rescheduled order, matching it to the nearest available agent on that date, maintaining a clear audit trail in the immutable history logs.
