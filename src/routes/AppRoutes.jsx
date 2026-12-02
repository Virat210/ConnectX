import React, { useEffect } from 'react';
import { Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';

// Layouts
import MainLayout from '../layouts/MainLayout';
import DashboardLayout from '../layouts/DashboardLayout';

// Pages
import Home from '../pages/Home';
import Login from '../pages/Login';
import Signup from '../pages/Signup';
import Dashboard from '../pages/Dashboard';
import CreateMeeting from '../pages/CreateMeeting';
import JoinMeeting from '../pages/JoinMeeting';
import MeetingRoom from '../pages/MeetingRoom';
import Profile from '../pages/Profile';
import MeetingHistory from '../pages/MeetingHistory';
import Settings from '../pages/Settings';
import Admin from '../pages/Admin';
import Helpdesk from '../pages/Helpdesk';

function AuthLoadingScreen() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-950 text-slate-100 gap-3">
      <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
      <p className="text-xs font-medium text-slate-400">Verifying ConnectX session...</p>
    </div>
  );
}

function ProtectedRoute() {
  const { isAuthenticated, user, loading, sessionChecked, verifySession } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!loading && !isAuthenticated && !sessionChecked) {
      verifySession();
    }
  }, [loading, isAuthenticated, sessionChecked, verifySession]);

  if (loading || (!isAuthenticated && !sessionChecked)) {
    return <AuthLoadingScreen />;
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <Outlet />;
}

function PublicAuthRoute() {
  const { isAuthenticated, user, loading } = useAuth();

  if (loading) {
    return <AuthLoadingScreen />;
  }

  if (isAuthenticated && user) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Outlet />;
}

export default function AppRoutes() {
  return (
    <Routes>
      {/* Public Landing Layout */}
      <Route element={<MainLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/helpdesk" element={<Helpdesk />} />
        <Route path="/support" element={<Helpdesk />} />
      </Route>

      {/* Auth Screens (Redirect to dashboard if already authenticated) */}
      <Route element={<PublicAuthRoute />}>
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
      </Route>

      {/* Protected Authenticated Routes */}
      <Route element={<ProtectedRoute />}>
        {/* Dedicated Fullscreen Meeting Room (Dark mode prioritized) */}
        <Route path="/meeting/:meetingId" element={<MeetingRoom />} />
        <Route path="/meeting" element={<Navigate to="/join-meeting" replace />} />

        {/* Authenticated Dashboard Layout */}
        <Route element={<DashboardLayout />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/create-meeting" element={<CreateMeeting />} />
          <Route path="/join-meeting" element={<JoinMeeting />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/history" element={<MeetingHistory />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/admin" element={<Admin />} />
        </Route>
      </Route>

      {/* Fallback */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
