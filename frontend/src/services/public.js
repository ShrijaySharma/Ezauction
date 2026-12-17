import { getAuctionApiUrl } from '../config';

export const getPublicPlayers = async () => {
    const res = await fetch(getAuctionApiUrl('/public/players'));
    if (!res.ok) throw new Error('Failed to fetch players');
    return res.json();
};

export const getPublicTeams = async () => {
    const res = await fetch(getAuctionApiUrl('/public/teams'));
    if (!res.ok) throw new Error('Failed to fetch teams');
    return res.json();
};

export const getPublicAuctionState = async () => {
    const res = await fetch(getAuctionApiUrl('/public/auction-state'));
    if (!res.ok) throw new Error('Failed to fetch auction state');
    return res.json();
};

export const getPublicCurrentBid = async () => {
    const res = await fetch(getAuctionApiUrl('/public/current-bid'));
    if (!res.ok) throw new Error('Failed to fetch current bid');
    return res.json();
};

export const getPublicTradingWindowStatus = async () => {
    const res = await fetch(getAuctionApiUrl('/public/trading-window'));
    if (!res.ok) throw new Error('Failed to fetch trading window status');
    return res.json();
};

export const getPublicTeamPurses = async (auctionId = null) => {
    try {
        const res = await fetch(getAuctionApiUrl('/host/team-purses', auctionId));
        if (!res.ok) return [];
        return res.json();
    } catch {
        return [];
    }
};

export const getPublicBroadcastConfig = async () => {
    try {
        const res = await fetch(getAuctionApiUrl('/public/broadcast-config'));
        if (!res.ok) return { theme: 'black_gold', hostDisplayMode: 'main' };
        return res.json();
    } catch {
        return { theme: 'black_gold', hostDisplayMode: 'main' };
    }
};

export const getPublicRegistrationForm = async (auctionId) => {
    const res = await fetch(getAuctionApiUrl('/public/registration-form', auctionId));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to load form');
    return data;
};

export const checkDuplicateMobile = async (auctionId, mobile) => {
    const res = await fetch(getAuctionApiUrl('/public/registration-check-duplicate', auctionId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile }),
    });
    const data = await res.json().catch(() => ({ duplicate: false }));
    return res.ok ? data : { duplicate: false };
};

export const submitPublicRegistration = async (auctionId, formData) => {
    const res = await fetch(getAuctionApiUrl('/public/register', auctionId), {
        method: 'POST',
        body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to submit form');
    return data;
};

export const getPublicRegistrationResponses = async (auctionId) => {
    const res = await fetch(getAuctionApiUrl('/public/registration-responses', auctionId));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to load registrations');
    return data;
};

