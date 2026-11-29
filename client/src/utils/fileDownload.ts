import apiClient from '../api/axios';

export const getAuthToken = (): string | null => {
  return localStorage.getItem('gradeai_token');
};

export const getErrorMessage = (err: any, fallback: string = 'An unexpected error occurred'): string => {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  return (
    err?.message ||
    err?.response?.data?.message ||
    err?.data?.message ||
    (Array.isArray(err?.errors) && err.errors[0]?.message) ||
    fallback
  );
};

/**
 * Fetches an authenticated file/report from the backend API using the Bearer header
 * and triggers a safe browser download (works inside sandboxed iframes without window.open).
 */
export const downloadAuthenticatedFile = async (
  endpointPath: string,
  filename: string
): Promise<void> => {
  const token = getAuthToken();
  const baseURL = (apiClient.defaults.baseURL || '/api').replace(/\/$/, '');
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const url = `${baseURL}${cleanPath}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!response.ok) {
    let errMsg = `Failed to download report (HTTP ${response.status})`;
    try {
      const json = await response.json();
      if (json?.message) errMsg = json.message;
    } catch {
      // Ignore JSON parse errors on non-JSON error responses
    }
    throw new Error(errMsg);
  }

  const blob = await response.blob();
  const contentType = response.headers.get('content-type') || blob.type || '';

  // Adjust extension if backend returned printable HTML report instead of binary PDF
  let finalFilename = filename;
  if (contentType.includes('text/html') && filename.endsWith('.pdf')) {
    finalFilename = filename.replace(/\.pdf$/i, '.html');
  }

  const blobUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.setAttribute('download', finalFilename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => window.URL.revokeObjectURL(blobUrl), 5000);
};
