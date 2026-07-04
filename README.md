# Last-Mile Delivery Tracker

A comprehensive, configuration-driven delivery management platform featuring role-based dashboards, auto-calculated shipping pricing, proximity-based agent auto-assignment, and an immutable status tracking log.

## Features

- **Role-Based Portals**: Customized dashboards for **Admins**, **Customers**, and **Delivery Agents**.
- **Dynamic Pricing Engine**: Calculates shipping charges based on dimensions, actual weight, volumetric weight (L×W×H / 5000), B2B/B2C rate cards, and COD surcharges.
- **Proximity Routing**: Auto-assigns orders to the closest available online delivery agent using GPS coordinates.
- **Fail-Safe Lifecycle**: Handles delivery failure attempts, customer rescheduling, agent unassignment, and notification delivery.
- **Audit Logging**: Maintains an immutable timeline of status updates logged with timestamps and actors.
- **Developer Debug Stream**: Logs simulated SMS/Email notifications on screen in real time.

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v20+ recommended)
- npm (Node Package Manager)

### Installation & Run

1. **Extract/Install Dependencies**:
   ```bash
   npm install
   ```

2. **Configure Environment**:
   Initialize `.env` file from the example template:
   ```bash
   cp .env.example .env
   ```
   *Note: Default environment variables inside `.env` work out of the box with a local SQLite database (`delivery_tracker.db`) running on port `3000`.*

3. **Start the Application**:
   To run in development watch mode:
   ```bash
   npm run dev
   ```
   Or standard run:
   ```bash
   npm start
   ```

4. **Access Portals**:
   Open your browser and navigate to:
   - Dashboard Login page: [http://localhost:3000/](http://localhost:3000/)

---

## Sandbox Accounts

Four default seeded accounts are available for sandbox testing. You can use the quick-fill buttons on the login screen:
- **Administrator**: `admin@tracker.com` (password: `admin123`)
- **Customer**: `customer@tracker.com` (password: `customer123`)
- **Agent 1**: `agent1@tracker.com` (password: `agent123`)
- **Agent 2**: `agent2@tracker.com` (password: `agent223`)

---

## DB Schema Layout

The platform uses SQLite with the following structure:

1. **`users`**: Customer, Agent, and Admin user accounts.
2. **`zones`**: Delivery logical zones (e.g. Zone A, Zone B).
3. **`areas`**: ZIP Codes / geographical sectors mapped to a specific Zone, containing Latitude and Longitude coordinates.
4. **`rate_cards`**: Configuration rules for pricing (Intra/Inter-zone base pricing, excess weight rates, and COD surcharges per order type).
5. **`agents`**: Agent availability status (`available`, `busy`, `offline`) and live coordinates.
6. **`orders`**: Full package metadata, pricing breakouts, status track, and assigned agent relationships.
7. **`order_history`**: Immutable ledger logging every order status transition, actor ID, and audit comments.

---

## API Documentation

All routes expect `Content-Type: application/json`. Protected endpoints require an `Authorization: Bearer <JWT_TOKEN>` header.

### Authentication
- `POST /api/auth/register` - Customer signup.
- `POST /api/auth/login` - Authenticates credentials and returns a token.
- `GET /api/auth/me` - Verifies token and returns profile data.

### Customer Operations
- `POST /api/customer/orders/calculate` - Estimate delivery fee breakouts before placing the order.
- `POST /api/customer/orders` - Place new order, calculates pricing, and runs auto-assignment.
- `GET /api/customer/orders` - Lists logged-in customer's orders.
- `GET /api/customer/orders/:id` - Fetch order coordinates, assignee, and history timeline.
- `POST /api/customer/orders/:id/reschedule` - Reschedules a `'Failed'` order for a new date.

### Agent Operations
- `GET /api/agent/orders` - View assigned queues.
- `PUT /api/agent/orders/:id/status` - Transition order states (`Picked Up`, `In Transit`, `Out for Delivery`, `Delivered`, `Failed` with reason).
- `PUT /api/agent/status` - Broadcast availability status and simulated coordinates.
- `GET /api/agent/status` - Retrieve profile status.

### Admin Operations
- `GET /api/admin/orders` - Fetch all orders (filters: status, zone, agent).
- `POST /api/admin/orders/assign` - Manually assign an agent.
- `POST /api/admin/orders/auto-assign` - Trigger nearest-agent auto-assignment on demand.
- `POST /api/admin/orders/override` - Direct status override.
- `GET /api/admin/zones` & `POST /api/admin/zones` - Manage zones.
- `POST /api/admin/areas` - Map ZIP codes to zones.
- `GET /api/admin/rates` & `PUT /api/admin/rates/:id` - Edit base weights, rate limits, and surcharges.

---

## Testing

To run the automated end-to-end integration test suite verifying the server, rate calculations, assignment engine, failures, and rescheduling flows:
```bash
npm test
```
