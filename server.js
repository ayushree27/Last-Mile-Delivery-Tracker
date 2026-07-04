const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const {
  db,
  dbRun,
  dbGet,
  dbAll,
  initDatabase
} = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'fallback_secret_123';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Simulated notification log path
const notificationLogPath = path.resolve(__dirname, 'notifications.log');

// Helper to write simulated notifications
function sendNotification(type, orderId, trackingNumber, customerEmail, customerName, status, additionalInfo = '') {
  const timestamp = new Date().toISOString();
  let message = '';
  
  if (type === 'email') {
    message = `[EMAIL SENT] To: ${customerName} <${customerEmail}> | Order: ${trackingNumber} (#${orderId}) | Status changed to: ${status}. ${additionalInfo}\n`;
  } else if (type === 'sms') {
    message = `[SMS SENT] To: Customer of Order ${trackingNumber} | Message: Your delivery status is now: ${status}. ${additionalInfo}\n`;
  }

  console.log(message.trim());
  fs.appendFileSync(notificationLogPath, `[${timestamp}] ${message}`);
}

// Authentication Middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.status(401).json({ error: 'Access token required' });

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
};

// Check user role helper
const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Unauthorized access for your role' });
    }
    next();
  };
};

// Helper: Calculate distance between coordinates
function calculateDistance(lat1, lon1, lat2, lon2) {
  const dLat = lat2 - lat1;
  const dLon = lon2 - lon1;
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

// Helper: Perform Order Charges Calculation
async function calculateOrderCharges({
  pickupZip,
  dropZip,
  length,
  width,
  height,
  actualWeight,
  orderType,
  paymentType
}) {
  // 1. Fetch Area and Zone details for pickup and drop
  const pickupArea = await dbGet("SELECT a.*, z.name as zone_name FROM areas a JOIN zones z ON a.zone_id = z.id WHERE a.zip_code = ?", [pickupZip]);
  const dropArea = await dbGet("SELECT a.*, z.name as zone_name FROM areas a JOIN zones z ON a.zone_id = z.id WHERE a.zip_code = ?", [dropZip]);

  if (!pickupArea) throw new Error(`Pickup ZIP Code ${pickupZip} is not served by our network.`);
  if (!dropArea) throw new Error(`Drop ZIP Code ${dropZip} is not served by our network.`);

  // 2. Determine Zone mapping (Inter-zone vs Intra-zone)
  const isInterZone = pickupArea.zone_id === dropArea.zone_id ? 0 : 1;

  // 3. Volumetric Weight Calculation (L * B * H / 5000)
  const volumetricWeight = (parseFloat(length) * parseFloat(width) * parseFloat(height)) / 5000.0;

  // 4. Chargeable weight
  const chargeableWeight = Math.max(parseFloat(actualWeight), volumetricWeight);

  // 5. Fetch appropriate Rate Card
  const rateCard = await dbGet(
    "SELECT * FROM rate_cards WHERE order_type = ? AND is_inter_zone = ?",
    [orderType, isInterZone]
  );

  if (!rateCard) {
    throw new Error(`Rate card not configured for Order Type: ${orderType} and Inter-Zone: ${isInterZone ? 'Yes' : 'No'}.`);
  }

  // 6. Charge Calculation
  const baseCharge = rateCard.base_rate;
  const excessWeight = Math.max(0, chargeableWeight - rateCard.base_weight);
  const weightCharge = excessWeight * rateCard.per_kg_excess_rate;
  const codCharge = paymentType === 'COD' ? rateCard.cod_surcharge : 0;
  const totalCharge = baseCharge + weightCharge + codCharge;

  return {
    pickupZone: pickupArea.zone_name,
    dropZone: dropArea.zone_name,
    isInterZone,
    volumetricWeight,
    chargeableWeight,
    baseCharge,
    weightCharge,
    codCharge,
    totalCharge
  };
}

// Helper: Auto-assign order to the nearest available agent
async function autoAssignAgent(orderId) {
  const order = await dbGet("SELECT * FROM orders WHERE id = ?", [orderId]);
  if (!order) return false;

  // Get pickup location coordinates
  const pickupArea = await dbGet("SELECT latitude, longitude FROM areas WHERE zip_code = ?", [order.pickup_zip]);
  if (!pickupArea) return false;

  // Find all available agents who are ONLINE
  const availableAgents = await dbAll(`
    SELECT u.id, u.name, a.current_latitude, a.current_longitude 
    FROM users u 
    JOIN agents a ON u.id = a.user_id 
    WHERE u.role = 'agent' AND a.status = 'available'
  `);

  if (availableAgents.length === 0) {
    return false; // No available agent found
  }

  // Calculate nearest agent
  let nearestAgent = null;
  let minDistance = Infinity;

  for (const agent of availableAgents) {
    const dist = calculateDistance(
      pickupArea.latitude,
      pickupArea.longitude,
      agent.current_latitude,
      agent.current_longitude
    );
    if (dist < minDistance) {
      minDistance = dist;
      nearestAgent = agent;
    }
  }

  if (nearestAgent) {
    // Update order with agent and change status
    await dbRun(
      "UPDATE orders SET assigned_agent_id = ?, status = 'Pending Assignment' WHERE id = ?",
      [nearestAgent.id, orderId]
    );

    // Mark agent as busy
    await dbRun("UPDATE agents SET status = 'busy' WHERE user_id = ?", [nearestAgent.id]);

    // Insert history log
    await dbRun(
      "INSERT INTO order_history (order_id, status, actor_id, notes) VALUES (?, ?, ?, ?)",
      [orderId, 'Pending Assignment', nearestAgent.id, `System automatically assigned to closest agent: ${nearestAgent.name} (Distance metric: ${minDistance.toFixed(4)})`]
    );

    // Notify Customer about agent assignment
    const customer = await dbGet("SELECT name, email FROM users WHERE id = ?", [order.customer_id]);
    sendNotification(
      'email',
      order.id,
      order.tracking_number,
      customer.email,
      customer.name,
      'Pending Assignment',
      `Delivery agent ${nearestAgent.name} has been assigned.`
    );
    
    return nearestAgent;
  }

  return false;
}

// ----------------------------------------------------
// AUTH ENDPOINTS
// ----------------------------------------------------

// Register (Customer only)
app.post('/api/auth/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }

  try {
    const passwordHash = bcrypt.hashSync(password, 10);
    const result = await dbRun(
      "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'customer')",
      [name, email, passwordHash]
    );
    res.status(201).json({ message: 'User registered successfully', userId: result.id });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'Email already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    const user = await dbGet("SELECT * FROM users WHERE email = ?", [email]);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, name: user.name },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get profile
app.get('/api/auth/me', authenticateToken, (req, res) => {
  res.json({ user: req.user });
});


// ----------------------------------------------------
// COMMON / METADATA ENDPOINTS
// ----------------------------------------------------

// List areas
app.get('/api/areas', async (req, res) => {
  try {
    const areas = await dbAll(`
      SELECT a.*, z.name as zone_name 
      FROM areas a 
      JOIN zones z ON a.zone_id = z.id 
      ORDER BY a.zip_code ASC
    `);
    res.json(areas);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ----------------------------------------------------
// CUSTOMER ENDPOINTS
// ----------------------------------------------------

// Calculate Charges Pre-Order
app.post('/api/customer/orders/calculate', authenticateToken, async (req, res) => {
  try {
    const charges = await calculateOrderCharges(req.body);
    res.json(charges);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Create Order
app.post('/api/customer/orders', authenticateToken, async (req, res) => {
  const {
    pickupAddress,
    pickupZip,
    dropAddress,
    dropZip,
    length,
    width,
    height,
    actualWeight,
    orderType,
    paymentType,
    scheduledDeliveryDate
  } = req.body;

  const customerId = req.user.role === 'admin' && req.body.customerId ? req.body.customerId : req.user.id;

  try {
    // 1. Calculate Charges and Validate Zips
    const charges = await calculateOrderCharges({
      pickupZip,
      dropZip,
      length,
      width,
      height,
      actualWeight,
      orderType,
      paymentType
    });

    // Generate tracking number
    const trackingNumber = 'TRK' + Date.now().toString().slice(-8) + Math.floor(10 + Math.random() * 90);

    // 2. Insert Order
    const result = await dbRun(`
      INSERT INTO orders (
        tracking_number, customer_id, pickup_address, pickup_zip, 
        drop_address, drop_zip, length, width, height, 
        actual_weight, volumetric_weight, chargeable_weight, 
        order_type, payment_type, base_charge, weight_charge, 
        cod_charge, total_charge, status, scheduled_delivery_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Assignment', ?)
    `, [
      trackingNumber,
      customerId,
      pickupAddress,
      pickupZip,
      dropAddress,
      dropZip,
      parseFloat(length),
      parseFloat(width),
      parseFloat(height),
      parseFloat(actualWeight),
      charges.volumetricWeight,
      charges.chargeableWeight,
      orderType,
      paymentType,
      charges.baseCharge,
      charges.weightCharge,
      charges.codCharge,
      charges.totalCharge,
      scheduledDeliveryDate
    ]);

    const orderId = result.id;

    // Log tracking history
    await dbRun(`
      INSERT INTO order_history (order_id, status, actor_id, notes) 
      VALUES (?, 'Pending Assignment', ?, 'Order created successfully')
    `, [orderId, req.user.id]);

    // Send Initial notification
    const customer = await dbGet("SELECT name, email FROM users WHERE id = ?", [customerId]);
    sendNotification(
      'email',
      orderId,
      trackingNumber,
      customer.email,
      customer.name,
      'Pending Assignment',
      `Order placed for ${scheduledDeliveryDate}. Charge: ₹${charges.totalCharge.toFixed(2)}.`
    );

    // 3. Attempt Auto-Assignment immediately
    const assignedAgent = await autoAssignAgent(orderId);

    res.status(201).json({
      message: 'Order created successfully',
      orderId,
      trackingNumber,
      charges,
      autoAssigned: !!assignedAgent,
      assignedAgent: assignedAgent ? { id: assignedAgent.id, name: assignedAgent.name } : null
    });

  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// View Customer Orders
app.get('/api/customer/orders', authenticateToken, async (req, res) => {
  try {
    const orders = await dbAll(`
      SELECT o.*, u.name as agent_name 
      FROM orders o 
      LEFT JOIN users u ON o.assigned_agent_id = u.id 
      WHERE o.customer_id = ? 
      ORDER BY o.created_at DESC
    `, [req.user.id]);
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// View specific order details and tracking timeline
app.get('/api/customer/orders/:id', authenticateToken, async (req, res) => {
  try {
    const order = await dbGet(`
      SELECT o.*, c.name as customer_name, c.email as customer_email, a.name as agent_name 
      FROM orders o 
      JOIN users c ON o.customer_id = c.id
      LEFT JOIN users a ON o.assigned_agent_id = a.id 
      WHERE o.id = ? AND (o.customer_id = ? OR ? = 'admin' OR o.assigned_agent_id = ?)
    `, [req.body.orderId || req.params.id, req.user.id, req.user.role, req.user.id]);

    if (!order) {
      return res.status(404).json({ error: 'Order not found or access denied' });
    }

    const timeline = await dbAll(`
      SELECT h.*, u.name as actor_name, u.role as actor_role 
      FROM order_history h 
      JOIN users u ON h.actor_id = u.id 
      WHERE h.order_id = ? 
      ORDER BY h.created_at ASC
    `, [req.body.orderId || req.params.id]);

    res.json({ order, timeline });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reschedule Failed Order
app.post('/api/customer/orders/:id/reschedule', authenticateToken, async (req, res) => {
  const { scheduledDeliveryDate } = req.body;
  const orderId = req.params.id;

  if (!scheduledDeliveryDate) {
    return res.status(400).json({ error: 'New delivery date is required' });
  }

  try {
    const order = await dbGet("SELECT * FROM orders WHERE id = ? AND customer_id = ?", [orderId, req.user.id]);
    
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    if (order.status !== 'Failed') {
      return res.status(400).json({ error: 'Only failed orders can be rescheduled' });
    }

    const previousAgentId = order.assigned_agent_id;

    // Reschedule order: set status to 'Rescheduled', clear assigned agent (reassign logic), update scheduled date
    await dbRun(`
      UPDATE orders 
      SET status = 'Rescheduled', assigned_agent_id = NULL, failure_reason = NULL, scheduled_delivery_date = ? 
      WHERE id = ?
    `, [scheduledDeliveryDate, orderId]);

    // Free the previous agent if they were busy
    if (previousAgentId) {
      await dbRun("UPDATE agents SET status = 'available' WHERE user_id = ?", [previousAgentId]);
    }

    // Insert history
    await dbRun(`
      INSERT INTO order_history (order_id, status, actor_id, notes) 
      VALUES (?, 'Rescheduled', ?, ?)
    `, [orderId, req.user.id, `Customer rescheduled delivery to: ${scheduledDeliveryDate}. Previous agent unassigned.`]);

    // Send Notification
    const customer = await dbGet("SELECT name, email FROM users WHERE id = ?", [req.user.id]);
    sendNotification('email', order.id, order.tracking_number, customer.email, customer.name, 'Rescheduled', `Rescheduled for ${scheduledDeliveryDate}.`);

    // Auto-assign order to the nearest available agent
    const assignedAgent = await autoAssignAgent(orderId);

    res.json({
      message: 'Order rescheduled successfully',
      autoAssigned: !!assignedAgent,
      assignedAgent: assignedAgent ? { id: assignedAgent.id, name: assignedAgent.name } : null
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ----------------------------------------------------
// AGENT ENDPOINTS
// ----------------------------------------------------

// View assigned orders
app.get('/api/agent/orders', authenticateToken, authorizeRoles('agent'), async (req, res) => {
  try {
    const orders = await dbAll(`
      SELECT o.*, u.name as customer_name 
      FROM orders o 
      JOIN users u ON o.customer_id = u.id 
      WHERE o.assigned_agent_id = ? 
      ORDER BY o.created_at DESC
    `, [req.user.id]);
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update agent profile/status/coordinates
app.put('/api/agent/status', authenticateToken, authorizeRoles('agent'), async (req, res) => {
  const { status, latitude, longitude } = req.body;

  if (!status || latitude === undefined || longitude === undefined) {
    return res.status(400).json({ error: 'Status, latitude, and longitude are required' });
  }

  try {
    await dbRun(`
      INSERT INTO agents (user_id, status, current_latitude, current_longitude) 
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET 
        status = excluded.status, 
        current_latitude = excluded.current_latitude, 
        current_longitude = excluded.current_longitude
    `, [req.user.id, status, parseFloat(latitude), parseFloat(longitude)]);

    res.json({ message: 'Agent status updated successfully', status, latitude, longitude });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get agent profile status
app.get('/api/agent/status', authenticateToken, authorizeRoles('agent'), async (req, res) => {
  try {
    const agent = await dbGet("SELECT * FROM agents WHERE user_id = ?", [req.user.id]);
    res.json(agent || { status: 'offline', current_latitude: 0, current_longitude: 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update assigned order status
app.put('/api/agent/orders/:id/status', authenticateToken, authorizeRoles('agent'), async (req, res) => {
  const orderId = req.params.id;
  const { status, failureReason } = req.body;

  const validStatuses = ['Picked Up', 'In Transit', 'Out for Delivery', 'Delivered', 'Failed'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'Invalid order status transition for agent' });
  }

  try {
    const order = await dbGet("SELECT * FROM orders WHERE id = ? AND assigned_agent_id = ?", [orderId, req.user.id]);
    if (!order) {
      return res.status(404).json({ error: 'Order not found or not assigned to you' });
    }

    let notes = `Status updated to ${status} by agent ${req.user.name}.`;
    let updateFields = "status = ?";
    let params = [status];

    if (status === 'Failed') {
      if (!failureReason) {
        return res.status(400).json({ error: 'Failure reason is required when status is Failed' });
      }
      updateFields += ", failure_reason = ?";
      params.push(failureReason);
      notes += ` Reason: ${failureReason}`;
    }

    params.push(orderId);

    // Update order status
    await dbRun(`UPDATE orders SET ${updateFields} WHERE id = ?`, params);

    // Log to order history
    await dbRun(`
      INSERT INTO order_history (order_id, status, actor_id, notes) 
      VALUES (?, ?, ?, ?)
    `, [orderId, status, req.user.id, notes]);

    // If Delivered or Failed, release the agent to be available again
    if (status === 'Delivered' || status === 'Failed') {
      await dbRun("UPDATE agents SET status = 'available' WHERE user_id = ?", [req.user.id]);
    }

    // Notify customer
    const customer = await dbGet("SELECT name, email FROM users WHERE id = ?", [order.customer_id]);
    sendNotification('email', order.id, order.tracking_number, customer.email, customer.name, status, failureReason ? `Reason: ${failureReason}` : '');
    sendNotification('sms', order.id, order.tracking_number, customer.email, customer.name, status, failureReason ? `Reason: ${failureReason}` : '');

    res.json({ message: 'Order status updated successfully', orderId, status });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ----------------------------------------------------
// ADMIN ENDPOINTS
// ----------------------------------------------------

// List all zones
app.get('/api/admin/zones', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const zones = await dbAll("SELECT * FROM zones");
    const areas = await dbAll("SELECT * FROM areas");
    
    // Map areas to zones
    const zonesWithAreas = zones.map(z => ({
      ...z,
      areas: areas.filter(a => a.zone_id === z.id)
    }));
    
    res.json(zonesWithAreas);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create new zone
app.post('/api/admin/zones', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error: 'Zone name is required' });

  try {
    const result = await dbRun("INSERT INTO zones (name, description) VALUES (?, ?)", [name, description]);
    res.status(201).json({ id: result.id, name, description });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'Zone name already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

// Add area to zone
app.post('/api/admin/areas', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { zipCode, areaName, zoneId, latitude, longitude } = req.body;
  if (!zipCode || !areaName || !zoneId || latitude === undefined || longitude === undefined) {
    return res.status(400).json({ error: 'zipCode, areaName, zoneId, latitude, and longitude are required' });
  }

  try {
    const result = await dbRun(
      "INSERT INTO areas (zip_code, area_name, zone_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)",
      [zipCode, areaName, parseInt(zoneId), parseFloat(latitude), parseFloat(longitude)]
    );
    res.status(201).json({ id: result.id, zipCode, areaName, zoneId, latitude, longitude });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'ZIP Code already mapped to a zone' });
    }
    res.status(500).json({ error: err.message });
  }
});

// Get rate cards
app.get('/api/admin/rates', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const rates = await dbAll("SELECT * FROM rate_cards");
    res.json(rates);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update rate card
app.put('/api/admin/rates/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const cardId = req.params.id;
  const { baseWeight, baseRate, perKgExcessRate, codSurcharge } = req.body;

  if (baseWeight === undefined || baseRate === undefined || perKgExcessRate === undefined || codSurcharge === undefined) {
    return res.status(400).json({ error: 'baseWeight, baseRate, perKgExcessRate, and codSurcharge are required' });
  }

  try {
    await dbRun(`
      UPDATE rate_cards 
      SET base_weight = ?, base_rate = ?, per_kg_excess_rate = ?, cod_surcharge = ? 
      WHERE id = ?
    `, [
      parseFloat(baseWeight),
      parseFloat(baseRate),
      parseFloat(perKgExcessRate),
      parseFloat(codSurcharge),
      cardId
    ]);

    res.json({ message: 'Rate card updated successfully', cardId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List all orders (with filters)
app.get('/api/admin/orders', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { status, zoneId, agentId } = req.query;
  let query = `
    SELECT o.*, c.name as customer_name, a.name as agent_name, 
           pz.name as pickup_zone_name, dz.name as drop_zone_name
    FROM orders o 
    JOIN users c ON o.customer_id = c.id 
    LEFT JOIN users a ON o.assigned_agent_id = a.id
    LEFT JOIN areas pa ON o.pickup_zip = pa.zip_code
    LEFT JOIN zones pz ON pa.zone_id = pz.id
    LEFT JOIN areas da ON o.drop_zip = da.zip_code
    LEFT JOIN zones dz ON da.zone_id = dz.id
    WHERE 1=1
  `;
  const params = [];

  if (status) {
    query += " AND o.status = ?";
    params.push(status);
  }
  if (zoneId) {
    query += " AND (pa.zone_id = ? OR da.zone_id = ?)";
    params.push(zoneId, zoneId);
  }
  if (agentId) {
    query += " AND o.assigned_agent_id = ?";
    params.push(agentId);
  }

  query += " ORDER BY o.created_at DESC";

  try {
    const orders = await dbAll(query, params);
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manual assignment by admin
app.post('/api/admin/orders/assign', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { orderId, agentId } = req.body;
  if (!orderId || !agentId) {
    return res.status(400).json({ error: 'orderId and agentId are required' });
  }

  try {
    const order = await dbGet("SELECT * FROM orders WHERE id = ?", [orderId]);
    const agent = await dbGet("SELECT u.name, a.status FROM users u JOIN agents a ON u.id = a.user_id WHERE u.id = ? AND u.role = 'agent'", [agentId]);

    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (!agent) return res.status(404).json({ error: 'Agent not found' });

    // Release old agent if busy
    if (order.assigned_agent_id) {
      await dbRun("UPDATE agents SET status = 'available' WHERE user_id = ?", [order.assigned_agent_id]);
    }

    // Update order
    await dbRun(
      "UPDATE orders SET assigned_agent_id = ?, status = 'Pending Assignment' WHERE id = ?",
      [agentId, orderId]
    );

    // Update new agent status
    await dbRun("UPDATE agents SET status = 'busy' WHERE user_id = ?", [agentId]);

    // Log history
    await dbRun(`
      INSERT INTO order_history (order_id, status, actor_id, notes) 
      VALUES (?, 'Pending Assignment', ?, ?)
    `, [orderId, req.user.id, `Admin manually assigned order to agent: ${agent.name}`]);

    // Send Notification
    const customer = await dbGet("SELECT name, email FROM users WHERE id = ?", [order.customer_id]);
    sendNotification('email', order.id, order.tracking_number, customer.email, customer.name, 'Pending Assignment', `Admin manually assigned agent ${agent.name}.`);

    res.json({ message: 'Order assigned successfully', orderId, agentId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Trigger Auto Assignment manually
app.post('/api/admin/orders/auto-assign', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { orderId } = req.body;
  if (!orderId) return res.status(400).json({ error: 'orderId is required' });

  try {
    const assignedAgent = await autoAssignAgent(orderId);
    if (assignedAgent) {
      res.json({ message: 'Auto-assignment successful', agent: { id: assignedAgent.id, name: assignedAgent.name } });
    } else {
      res.status(400).json({ error: 'No available delivery agent found nearby.' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin status override
app.post('/api/admin/orders/override', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { orderId, status, notes } = req.body;
  if (!orderId || !status) {
    return res.status(400).json({ error: 'orderId and status are required' });
  }

  try {
    const order = await dbGet("SELECT * FROM orders WHERE id = ?", [orderId]);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    // Handle agent release if setting to final state
    if ((status === 'Delivered' || status === 'Failed') && order.assigned_agent_id) {
      await dbRun("UPDATE agents SET status = 'available' WHERE user_id = ?", [order.assigned_agent_id]);
    }

    await dbRun("UPDATE orders SET status = ? WHERE id = ?", [status, orderId]);

    // Log history
    await dbRun(`
      INSERT INTO order_history (order_id, status, actor_id, notes) 
      VALUES (?, ?, ?, ?)
    `, [orderId, status, req.user.id, `Admin status override. Note: ${notes || 'None'}`]);

    // Send Notification
    const customer = await dbGet("SELECT name, email FROM users WHERE id = ?", [order.customer_id]);
    sendNotification('email', order.id, order.tracking_number, customer.email, customer.name, status, `Admin override: ${notes || 'None'}`);

    res.json({ message: 'Order status overridden successfully', orderId, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get available agents
app.get('/api/admin/agents', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const agents = await dbAll(`
      SELECT u.id, u.name, u.email, a.status, a.current_latitude, a.current_longitude 
      FROM users u 
      JOIN agents a ON u.id = a.user_id 
      WHERE u.role = 'agent'
    `);
    res.json(agents);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Read simulated notifications
app.get('/api/notifications', async (req, res) => {
  try {
    if (!fs.existsSync(notificationLogPath)) {
      return res.json([]);
    }
    const content = fs.readFileSync(notificationLogPath, 'utf8');
    const logs = content.trim().split('\n').filter(Boolean).map(line => {
      const match = line.match(/^\[(.*?)\] (.*)$/);
      if (match) {
        return { timestamp: match[1], message: match[2] };
      }
      return { timestamp: new Date().toISOString(), message: line };
    });
    res.json(logs.reverse().slice(0, 50)); // Return latest 50 logs
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Serve frontend paths to handle SPA routes nicely
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/customer', (req, res) => res.sendFile(path.join(__dirname, 'public', 'customer.html')));
app.get('/agent', (req, res) => res.sendFile(path.join(__dirname, 'public', 'agent.html')));

// Fallback error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Something went wrong on the server!' });
});

// Initialize database then start server
initDatabase().then(() => {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error("Failed to initialize database:", err);
});
