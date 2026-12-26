import { lazy, Suspense } from 'react';
import { Toaster } from '@/components/ui/toaster';
import { Toaster as Sonner } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { ThemeProvider } from '@/contexts/ThemeProvider';
import { Layout } from '@/components/Layout';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { ErrorBoundary } from '@/components/ErrorBoundary';

// One chunk per route, so the landing page does not pay for charts, the admin
// sync pipeline, or the spreadsheet importer.
const Dashboard = lazy(() => import('@/components/Dashboard').then((m) => ({ default: m.Dashboard })));
const FundExplorer = lazy(() =>
  import('@/components/FundExplorer').then((m) => ({ default: m.FundExplorer })),
);
const SIPTracker = lazy(() =>
  import('@/components/SIPTracker').then((m) => ({ default: m.SIPTracker })),
);
const FundDetail = lazy(() => import('./pages/FundDetail'));
const Builder = lazy(() => import('./pages/Builder'));
const Evaluate = lazy(() => import('./pages/Evaluate'));
const Profile = lazy(() => import('./pages/Profile'));
const Portfolio = lazy(() => import('./pages/Portfolio'));
const Goals = lazy(() => import('./pages/Goals'));
const Reports = lazy(() => import('./pages/Reports'));
const Admin = lazy(() => import('./pages/Admin'));
const NotFound = lazy(() => import('./pages/NotFound'));

const queryClient = new QueryClient();

// Keyed by path so that navigating away from a broken page clears the error.
const RouteErrorBoundary = ({ children }: { children: React.ReactNode }) => (
  <ErrorBoundary key={useLocation().pathname}>{children}</ErrorBoundary>
);

const App = () => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <AuthProvider>
        <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter
          basename={import.meta.env.BASE_URL}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Layout>
            <RouteErrorBoundary>
            <Suspense
              fallback={
                <div className="flex h-64 items-center justify-center text-muted-foreground">
                  Loading…
                </div>
              }
            >
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/explorer" element={<FundExplorer />} />
              <Route path="/builder" element={<Builder />} />
              {/* Public on purpose: signing in only adds the ability to save. */}
              <Route path="/evaluate" element={<Evaluate />} />
              <Route path="/fund/:id" element={<FundDetail />} />
              <Route element={<ProtectedRoute />}>
                <Route path="/profile" element={<Profile />} />
                <Route path="/sip" element={<SIPTracker />} />
                <Route path="/portfolio" element={<Portfolio />} />
                <Route path="/goals" element={<Goals />} />
                <Route path="/reports" element={<Reports />} />
              </Route>
              <Route path="/admin" element={<Admin />} />
              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="*" element={<NotFound />} />
            </Routes>
            </Suspense>
            </RouteErrorBoundary>
          </Layout>
        </BrowserRouter>
        </TooltipProvider>
      </AuthProvider>
    </ThemeProvider>
  </QueryClientProvider>
);

export default App;
