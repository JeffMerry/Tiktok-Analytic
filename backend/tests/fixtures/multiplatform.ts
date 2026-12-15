/** Synthetic data only. The YouTube row tests identity separation, not an adapter. */
export const multiplatformFixture = {
  workspaces: [
    { id: '10000000-0000-4000-8000-000000000001', name: 'Team A', timezone: 'Asia/Bangkok' },
    { id: '10000000-0000-4000-8000-000000000002', name: 'Team B', timezone: 'Asia/Bangkok' },
  ],
  creators: [
    { id: '20000000-0000-4000-8000-000000000001', workspace_id: '10000000-0000-4000-8000-000000000001', display_name: 'Creator A' },
    { id: '20000000-0000-4000-8000-000000000002', workspace_id: '10000000-0000-4000-8000-000000000002', display_name: 'Creator B' },
  ],
  accounts: [
    { id: '30000000-0000-4000-8000-000000000001', workspace_id: '10000000-0000-4000-8000-000000000001', creator_id: '20000000-0000-4000-8000-000000000001', platform: 'tiktok', external_account_id: null, current_handle: 'creator_a', identity_status: 'handle_only' },
    { id: '30000000-0000-4000-8000-000000000002', workspace_id: '10000000-0000-4000-8000-000000000001', creator_id: '20000000-0000-4000-8000-000000000001', platform: 'youtube', external_account_id: 'synthetic-channel', current_handle: 'creator_a', identity_status: 'verified' },
    { id: '30000000-0000-4000-8000-000000000003', workspace_id: '10000000-0000-4000-8000-000000000002', creator_id: '20000000-0000-4000-8000-000000000002', platform: 'tiktok', external_account_id: null, current_handle: 'creator_b', identity_status: 'handle_only' },
  ],
  publications: [
    { id: '40000000-0000-4000-8000-000000000001', account_id: '30000000-0000-4000-8000-000000000001', platform: 'tiktok', external_publication_id: 'shared-external-id', title: null, published_at: null, duration_ms: null },
    { id: '40000000-0000-4000-8000-000000000002', account_id: '30000000-0000-4000-8000-000000000002', platform: 'youtube', external_publication_id: 'shared-external-id', title: 'Synthetic publication', published_at: '2026-12-01T00:00:00Z', duration_ms: '60000' },
  ],
  publicationObservations: [
    { id: '50000000-0000-4000-8000-000000000001', publication_id: '40000000-0000-4000-8000-000000000001', observed_at: '2026-12-14T01:00:00Z', views: '9007199254740993', likes: '0', comments: null, shares: null, metric_status: 'legacy_unknown' },
    { id: '50000000-0000-4000-8000-000000000002', publication_id: '40000000-0000-4000-8000-000000000001', observed_at: '2026-12-14T10:00:00Z', views: '9007199254740994', likes: '1', comments: null, shares: null, metric_status: 'legacy_unknown' },
  ],
} as const;
