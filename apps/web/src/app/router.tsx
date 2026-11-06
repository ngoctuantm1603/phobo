import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Link, Navigate, Outlet, useLocation, useParams } from 'react-router-dom';
import type { Action } from '@phobo/permissions';
import { useAuth } from '../lib/auth';
import { decideAccess } from '../lib/access';
import { AppShell } from './layout/AppShell';
import {
  AuthMfaChallengeScreen,
  AuthMfaSetupScreen,
  AuthSessionsScreen,
} from '../features/auth/AuthMfaScreens';

const Overview = lazy(() => import('../features/overview/OverviewScreen'));
const Login = lazy(() => import('../features/auth/LoginScreen'));
const Invitations = lazy(() => import('../features/auth/InviteAcceptScreen'));
const Organization = lazy(() => import('../features/org/OrgScreen'));
const Notifications = lazy(() => import('../features/notifications/NotificationsScreen'));
const ContentList = lazy(() => import('../features/content/ContentListScreen'));
const ContentCreate = lazy(() => import('../features/content/ContentCreateScreen'));
const ContentDetail = lazy(() => import('../features/content/ContentDetailScreen'));
const Media = lazy(() => import('../features/media/MediaScreen'));
const CampaignList = lazy(() => import('../features/campaigns/CampaignListScreen'));
const CampaignCreate = lazy(() => import('../features/campaigns/CampaignCreateScreen'));
const CampaignDetail = lazy(() => import('../features/campaigns/CampaignDetailScreen'));
const Publications = lazy(() => import('../features/publications/PublicationsScreen'));
const Pages = lazy(() => import('../features/pages/PagesScreen'));
const Meta = lazy(() => import('../features/meta/MetaConnectionsScreen'));
const Admin = lazy(() => import('../features/admin/AdminScreen'));
const Audit = lazy(() => import('../features/audit/AuditScreen'));
const Insights = lazy(() => import('../features/insights/InsightsScreen'));
const Help = lazy(() => import('../features/help/HelpScreen'));

function Deferred({ children }: { children: ReactNode }) {
  return <Suspense fallback={<p className="p-8 text-slate-500">Đang tải màn hình…</p>}>{children}</Suspense>;
}

function Protected({ action }: { action?: Action }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  const decision = decideAccess(me, loading, action);
  if (decision === 'loading') return <p className="p-8 text-slate-500">Đang xác thực…</p>;
  if (decision === 'login')
    return <Navigate to={`/login?returnTo=${encodeURIComponent(location.pathname)}`} replace />;
  if (decision === 'mfa') return <Navigate to="/auth/mfa/setup" replace />;
  if (decision === 'forbidden') return <ForbiddenScreen />;
  return <Outlet />;
}

export function ForbiddenScreen() {
  return (
    <div role="alert" className="p-8">
      <h1 className="text-xl font-semibold">Không có quyền truy cập (403)</h1>
      <p>Bạn không có quyền mở màn hình này.</p>
      <Link
        className="mt-4 inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white"
        to="/"
      >
        Về tổng quan
      </Link>
    </div>
  );
}

function ParamContent() {
  const { id } = useParams();
  return <ContentDetail itemId={id ?? ''} />;
}
function ParamCampaign() {
  const { id } = useParams();
  return <CampaignDetail campaignId={id ?? ''} />;
}

export const router = createBrowserRouter([
  {
    path: '/login',
    element: (
      <Deferred>
        <Login />
      </Deferred>
    ),
  },
  {
    path: '/invite/:token',
    element: (
      <Deferred>
        <Invitations />
      </Deferred>
    ),
  },
  { path: '/auth/mfa', element: <AuthMfaChallengeScreen /> },
  { path: '/auth/mfa/setup', element: <AuthMfaSetupScreen /> },
  {
    element: <Protected />,
    children: [
      { path: '/auth/sessions', element: <AuthSessionsScreen /> },
      {
        element: <AppShell />,
        children: [
          {
            index: true,
            element: (
              <Deferred>
                <Overview />
              </Deferred>
            ),
          },
          {
            element: <Protected action="brand.view" />,
            children: [
              {
                path: '/org',
                element: (
                  <Deferred>
                    <Organization />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="page.view" />,
            children: [
              {
                path: '/pages',
                element: (
                  <Deferred>
                    <Pages />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="content.view" />,
            children: [
              {
                path: '/content',
                element: (
                  <Deferred>
                    <ContentList />
                  </Deferred>
                ),
              },
              {
                element: <Protected action="content.create" />,
                children: [
                  {
                    path: '/content/new',
                    element: (
                      <Deferred>
                        <ContentCreate />
                      </Deferred>
                    ),
                  },
                ],
              },
              {
                path: '/content/:id',
                element: (
                  <Deferred>
                    <ParamContent />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="media.view" />,
            children: [
              {
                path: '/media',
                element: (
                  <Deferred>
                    <Media />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="campaign.manage" />,
            children: [
              {
                path: '/campaigns',
                element: (
                  <Deferred>
                    <CampaignList />
                  </Deferred>
                ),
              },
              {
                path: '/campaigns/new',
                element: (
                  <Deferred>
                    <CampaignCreate />
                  </Deferred>
                ),
              },
              {
                path: '/campaigns/:id',
                element: (
                  <Deferred>
                    <ParamCampaign />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="publication.view" />,
            children: [
              {
                path: '/publications',
                element: (
                  <Deferred>
                    <Publications />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="insights.view" />,
            children: [
              {
                path: '/insights',
                element: (
                  <Deferred>
                    <Insights />
                  </Deferred>
                ),
              },
            ],
          },
          {
            path: '/help',
            element: (
              <Deferred>
                <Help />
              </Deferred>
            ),
          },
          {
            element: <Protected action="notification.manage" />,
            children: [
              {
                path: '/notifications',
                element: (
                  <Deferred>
                    <Notifications />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="meta.connect" />,
            children: [
              {
                path: '/meta/connections',
                element: (
                  <Deferred>
                    <Meta />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="admin.health" />,
            children: [
              {
                path: '/admin',
                element: (
                  <Deferred>
                    <Admin />
                  </Deferred>
                ),
              },
            ],
          },
          {
            element: <Protected action="audit.view" />,
            children: [
              {
                path: '/audit',
                element: (
                  <Deferred>
                    <Audit />
                  </Deferred>
                ),
              },
            ],
          },
        ],
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);
