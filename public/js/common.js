// API wrapper and common utilities
const API_URL = ''; // Same domain

// API fetch wrapper with Auth headers
async function apiFetch(endpoint, options = {}) {
  const token = localStorage.getItem('token');
  const headers = {
    'Content-Type': 'application/json',
    ...(token && { 'Authorization': `Bearer ${token}` }),
    ...options.headers
  };

  const response = await fetch(`${API_URL}${endpoint}`, {
    ...options,
    headers
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'API Request failed');
  }
  return data;
}

// Redirect based on role if logged in
function checkAuthAndRedirect() {
  const token = localStorage.getItem('token');
  const userStr = localStorage.getItem('user');
  
  if (token && userStr) {
    const user = JSON.parse(userStr);
    const currentPage = window.location.pathname;
    
    if (currentPage === '/' || currentPage === '/index.html' || currentPage === '') {
      if (user.role === 'admin') window.location.href = '/admin';
      else if (user.role === 'customer') window.location.href = '/customer';
      else if (user.role === 'agent') window.location.href = '/agent';
    }
  } else {
    // If not on login page and not logged in, redirect to login
    const currentPage = window.location.pathname;
    if (currentPage !== '/' && currentPage !== '/index.html' && currentPage !== '') {
      window.location.href = '/';
    }
  }
}

// Perform logout
function logout() {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  window.location.href = '/';
}

// Load navigation header details
function setupHeader() {
  const userStr = localStorage.getItem('user');
  if (userStr) {
    const user = JSON.parse(userStr);
    const nameEl = document.getElementById('header-user-name');
    const roleEl = document.getElementById('header-user-role');
    
    if (nameEl) nameEl.textContent = user.name;
    if (roleEl) roleEl.textContent = user.role;
  }
}

// Set up log stream in debug console
function initDebugConsole() {
  const debugContainer = document.getElementById('debug-logs');
  if (!debugContainer) return;

  async function fetchLogs() {
    try {
      const logs = await apiFetch('/api/notifications');
      debugContainer.innerHTML = '';
      if (logs.length === 0) {
        debugContainer.innerHTML = '<div class="debug-log-item"><span class="debug-log-time">System:</span> No notifications sent yet.</div>';
        return;
      }
      logs.forEach(log => {
        const item = document.createElement('div');
        item.className = 'debug-log-item';
        
        const timeSpan = document.createElement('span');
        timeSpan.className = 'debug-log-time';
        // Formatted timestamp
        const time = new Date(log.timestamp).toLocaleTimeString();
        timeSpan.textContent = `[${time}]`;
        
        const messageText = document.createTextNode(` ${log.message}`);
        
        item.appendChild(timeSpan);
        item.appendChild(messageText);
        debugContainer.appendChild(item);
      });
    } catch (err) {
      console.error("Failed to fetch notification logs:", err);
    }
  }

  // Initial fetch and poll every 4 seconds
  fetchLogs();
  setInterval(fetchLogs, 4000);
}

// Helper: format date
function formatDate(dateString) {
  const date = new Date(dateString);
  return date.toLocaleDateString(undefined, { 
    year: 'numeric', 
    month: 'short', 
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}
