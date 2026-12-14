import api from './auth';

export const listAuctions = async () => {
  const response = await api.get('/super-admin/auctions');
  return response.data;
};

export const createAuction = async (id, name) => {
  const response = await api.post('/super-admin/auctions', { id, name });
  return response.data;
};

export const getAuction = async (auctionId) => {
  const response = await api.get(`/super-admin/auctions/${auctionId}`);
  return response.data;
};

export const updateAuctionStatus = async (auctionId, status) => {
  const response = await api.patch(`/super-admin/auctions/${auctionId}/status`, { status });
  return response.data;
};

export const resetAuction = async (auctionId) => {
  const response = await api.post(`/super-admin/auctions/${auctionId}/reset`);
  return response.data;
};

export const regenCreds = async (auctionId) => {
  const response = await api.post(`/super-admin/auctions/${auctionId}/regen-creds`);
  return response.data;
};

export const deleteAuction = async (auctionId) => {
  const response = await api.delete(`/super-admin/auctions/${auctionId}`);
  return response.data;
};

export const getAuctionForm = async (auctionId) => {
  const response = await api.get(`/super-admin/auctions/${auctionId}/form`);
  return response.data;
};

export const saveAuctionForm = async (auctionId, formData) => {
  const response = await api.put(`/super-admin/auctions/${auctionId}/form`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 60000,
  });
  return response.data;
};

export const purgeAuctionFormFields = async (auctionId, fieldIds, removeFromForm = true) => {
  const response = await api.delete(`/super-admin/auctions/${auctionId}/form/fields`, {
    data: { fieldIds, removeFromForm },
    timeout: 60000,
  });
  return response.data;
};

export const getSuperAdminRequests = async (auctionId) => {
  const response = await api.get(`/super-admin/auctions/${auctionId}/requests`);
  return response.data;
};

export const acceptSuperAdminRequest = async (auctionId, requestId, overrides = {}) => {
  const response = await api.post(`/super-admin/auctions/${auctionId}/requests/${requestId}/accept`, overrides);
  return response.data;
};

export const acceptAllSuperAdminRequests = async (auctionId) => {
  const response = await api.post(`/super-admin/auctions/${auctionId}/requests/accept-all`, {}, { timeout: 60000 });
  return response.data;
};

export const rejectSuperAdminRequest = async (auctionId, requestId) => {
  const response = await api.post(`/super-admin/auctions/${auctionId}/requests/${requestId}/reject`);
  return response.data;
};
