import axios from 'axios';

// Create standard API instance. In mock mode, this is not used for real network traffic.
// Ready to switch to a real backend by updating baseURL.
const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 60000,
});

apiClient.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('gradeai_token');
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

apiClient.interceptors.response.use(
  (response) => response.data,
  async (error) => {
    const config = error?.config as any;
    const method = (config?.method || 'get').toLowerCase();
    const status = error?.response?.status;
    const isTransient =
      error?.code === 'ECONNABORTED' ||
      error?.code === 'ERR_NETWORK' ||
      String(error?.message || '').toLowerCase().includes('timeout') ||
      String(error?.message || '').toLowerCase().includes('network Error') ||
      status === 502 ||
      status === 503 ||
      status === 504;

    if (config && method === 'get' && isTransient && (config.__retryCount || 0) < 2) {
      config.__retryCount = (config.__retryCount || 0) + 1;
      await new Promise((resolve) => setTimeout(resolve, 600 * config.__retryCount));
      return apiClient.request(config);
    }

    if (status === 401) {
      localStorage.removeItem('gradeai_token');
      localStorage.removeItem('gradeai_user');
      const path = window.location.pathname;
      if (path !== '/' && !path.startsWith('/auth')) {
        window.location.href = '/auth/login';
      }
    }
    return Promise.reject(error.response?.data || error.message);
  }
);

export default apiClient;
