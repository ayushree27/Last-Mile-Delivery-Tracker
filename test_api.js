const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 3000;
let serverProcess = null;

// Helper to make HTTP requests using Node.js built-in 'http' module
function httpRequest(options, postData = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, rawBody: data });
        }
      });
    });

    req.on('error', (err) => reject(err));

    if (postData) {
      req.write(JSON.stringify(postData));
    }
    req.end();
  });
}

// Start the Express server
function startServer() {
  return new Promise((resolve, reject) => {
    // Delete existing test DB to ensure fresh state
    const dbPath = path.resolve(__dirname, 'delivery_tracker.db');
    if (fs.existsSync(dbPath)) {
      try {
        fs.unlinkSync(dbPath);
      } catch (e) {
        console.log("Could not delete existing db (might be locked). Continuing...");
      }
    }

    const logPath = path.resolve(__dirname, 'notifications.log');
    if (fs.existsSync(logPath)) {
      try {
        fs.unlinkSync(logPath);
      } catch (e) {}
    }

    console.log("Launching Express server...");
    serverProcess = spawn('node', ['server.js'], {
      env: { ...process.env, PORT: PORT.toString(), DB_FILE: 'delivery_tracker.db' },
      stdio: 'pipe'
    });

    serverProcess.stdout.on('data', (data) => {
      const output = data.toString();
      console.log(`[Server stdout] ${output.trim()}`);
      if (output.includes('Server running at')) {
        resolve();
      }
    });

    serverProcess.stderr.on('data', (data) => {
      console.error(`[Server stderr] ${data.toString()}`);
    });

    serverProcess.on('error', (err) => reject(err));

    // Fallback timer
    setTimeout(() => resolve(), 3000);
  });
}

async function runTests() {
  console.log("\n=============================================");
  console.log("STARTING LAST-MILE DELIVERY TRACKER TEST SUITE");
  console.log("=============================================\n");

  let customerToken = '';
  let agentToken = '';
  let orderId = null;
  let trackingNumber = '';
  let assignedAgentId = null;

  // 1. Check health / Landing
  console.log("Step 1: Checking server home static page...");
  const homeRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: '/',
    method: 'GET'
  });
  if (homeRes.status === 200) {
    console.log("✅ Server is up and serving pages.");
  } else {
    throw new Error(`Failed to load landing page. Status: ${homeRes.status}`);
  }

  // 2. Register a new Customer
  console.log("\nStep 2: Registering a new customer...");
  const regRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: '/api/auth/register',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    name: 'Gotham Enterprises',
    email: 'gotham@customer.com',
    password: 'password123'
  });
  
  if (regRes.status === 201) {
    console.log(`✅ Customer registered successfully. User ID: ${regRes.body.userId}`);
  } else {
    throw new Error(`Registration failed: ${JSON.stringify(regRes.body)}`);
  }

  // 3. Login Customer
  console.log("\nStep 3: Authenticating customer...");
  const loginRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: '/api/auth/login',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    email: 'gotham@customer.com',
    password: 'password123'
  });

  if (loginRes.status === 200 && loginRes.body.token) {
    customerToken = loginRes.body.token;
    console.log("✅ Customer logged in successfully. Token generated.");
  } else {
    throw new Error(`Login failed: ${JSON.stringify(loginRes.body)}`);
  }

  // 4. Calculate Rate Cards before placing order
  console.log("\nStep 4: Calculating rate for an order...");
  const rateRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: '/api/customer/orders/calculate',
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${customerToken}`
    }
  }, {
    pickupZip: '110001', // Zone A
    dropZip: '110019', // Zone B -> Inter-zone
    length: 30,
    width: 20,
    height: 15, // Volumetric = 30*20*15 / 5000 = 1.8 kg
    actualWeight: 3.5, // Chargeable weight should be 3.5 kg
    orderType: 'B2C',
    paymentType: 'COD'
  });

  if (rateRes.status === 200) {
    console.log("✅ Rate calculation succeeded.");
    console.log(`   Pickup Zone: ${rateRes.body.pickupZone}`);
    console.log(`   Drop Zone: ${rateRes.body.dropZone}`);
    console.log(`   Chargeable Weight: ${rateRes.body.chargeableWeight} kg`);
    console.log(`   COD Charge: ₹${rateRes.body.codCharge}`);
    console.log(`   Total estimated fee: ₹${rateRes.body.totalCharge}`);
  } else {
    throw new Error(`Rate calculation failed: ${JSON.stringify(rateRes.body)}`);
  }

  // 5. Create Order & Validate Auto-Assignment
  console.log("\nStep 5: Placing order and validating nearest agent auto-assignment...");
  const orderRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: '/api/customer/orders',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${customerToken}`
    }
  }, {
    pickupAddress: 'Wayne Tower, Suite 100',
    pickupZip: '110001', // Zone A
    dropAddress: 'Arkham Asylum, Cell Block 4',
    dropZip: '110019', // Zone B
    length: 30,
    width: 20,
    height: 15,
    actualWeight: 3.5,
    orderType: 'B2C',
    paymentType: 'COD',
    scheduledDeliveryDate: '2026-07-04'
  });

  if (orderRes.status === 201) {
    orderId = orderRes.body.orderId;
    trackingNumber = orderRes.body.trackingNumber;
    console.log(`✅ Order placed successfully! Tracking: ${trackingNumber}`);
    console.log(`   Auto assigned: ${orderRes.body.autoAssigned}`);
    if (orderRes.body.autoAssigned) {
      assignedAgentId = orderRes.body.assignedAgent.id;
      console.log(`   Assigned Agent: ${orderRes.body.assignedAgent.name} (ID: ${assignedAgentId})`);
    } else {
      throw new Error("Expected auto-assignment to succeed but it returned false.");
    }
  } else {
    throw new Error(`Order creation failed: ${JSON.stringify(orderRes.body)}`);
  }

  // 6. Login as Assigned Agent (Agent 1 is close to 110001 and should have been assigned)
  console.log("\nStep 6: Logging in as the assigned agent...");
  const agentLoginRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: '/api/auth/login',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    email: 'agent1@tracker.com', // Seeded agent 1
    password: 'agent123'
  });

  if (agentLoginRes.status === 200 && agentLoginRes.body.token) {
    agentToken = agentLoginRes.body.token;
    console.log(`✅ Agent logged in successfully. Agent ID: ${agentLoginRes.body.user.id}`);
  } else {
    throw new Error(`Agent login failed: ${JSON.stringify(agentLoginRes.body)}`);
  }

  // 7. Update status to In Transit
  console.log("\nStep 7: Updating order status to 'In Transit' by Agent...");
  const transitRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: `/api/agent/orders/${orderId}/status`,
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${agentToken}`
    }
  }, {
    status: 'In Transit'
  });

  if (transitRes.status === 200) {
    console.log("✅ Status updated to 'In Transit' successfully.");
  } else {
    throw new Error(`Status update failed: ${JSON.stringify(transitRes.body)}`);
  }

  // 8. Update status to Failed (Delivery attempt failure)
  console.log("\nStep 8: Simulating failed delivery attempt...");
  const failedRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: `/api/agent/orders/${orderId}/status`,
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${agentToken}`
    }
  }, {
    status: 'Failed',
    failureReason: 'Customer Unavailable / Door Locked'
  });

  if (failedRes.status === 200) {
    console.log("✅ Order flagged as Failed successfully.");
  } else {
    throw new Error(`Failed update failed: ${JSON.stringify(failedRes.body)}`);
  }

  // 9. Reschedule failed order as Customer
  console.log("\nStep 9: Rescheduling the order as Customer...");
  const rescheduleRes = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: `/api/customer/orders/${orderId}/reschedule`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${customerToken}`
    }
  }, {
    scheduledDeliveryDate: '2026-07-05'
  });

  if (rescheduleRes.status === 200) {
    console.log("✅ Order rescheduled successfully.");
    console.log(`   Re-auto assigned: ${rescheduleRes.body.autoAssigned}`);
    if (rescheduleRes.body.autoAssigned) {
      console.log(`   New Assigned Agent: ${rescheduleRes.body.assignedAgent.name}`);
    } else {
      console.log("⚠️ No agent available immediately. Queued for assignment.");
    }
  } else {
    throw new Error(`Reschedule failed: ${JSON.stringify(rescheduleRes.body)}`);
  }

  // 10. Verify Tracking Timeline History
  console.log("\nStep 10: Fetching tracking details & timeline...");
  const trackDetails = await httpRequest({
    hostname: 'localhost',
    port: PORT,
    path: `/api/customer/orders/${orderId}`,
    method: 'GET',
    headers: { 'Authorization': `Bearer ${customerToken}` }
  });

  if (trackDetails.status === 200) {
    console.log("✅ Tracking timeline retrieved successfully. Current Status:", trackDetails.body.order.status);
    console.log("   --- Timeline Entries ---");
    trackDetails.body.timeline.forEach((item, index) => {
      console.log(`   [${index + 1}] Status: ${item.status} | Note: ${item.notes}`);
    });
  } else {
    throw new Error(`Failed to load tracking details: ${JSON.stringify(trackDetails.body)}`);
  }

  console.log("\n=============================================");
  console.log("ALL INTEGRATION TESTS COMPLETED SUCCESSFULLY!");
  console.log("=============================================\n");
}

// Start testing
startServer()
  .then(() => runTests())
  .then(() => {
    console.log("Tests passed. Exiting...");
    if (serverProcess) serverProcess.kill();
    process.exit(0);
  })
  .catch(err => {
    console.error("❌ TEST RUN FAILED:", err);
    if (serverProcess) serverProcess.kill();
    process.exit(1);
  });
