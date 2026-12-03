import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { NAV_ITEMS, canAccessNav } from './config/navigation.config';
import { Sidebar } from './components/Sidebar';
import { useIdleTimeout } from './hooks/useIdleTimeout';
import { authService } from './services/auth.service';
import { IdleWarningModal } from './components/IdleWarningModal';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { PatientAuthProvider, usePatientAuth } from './contexts/PatientAuthContext';
import { ThemeProvider, useTheme } from './contexts/ThemeContext';
import { SystemSettingsProvider, useSystemSettings } from './contexts/SystemSettingsContext';
import { ToastProvider } from './contexts/ToastContext';
import { PatientsPage } from './pages/PatientsPage';
import { PatientFormPage } from './pages/PatientFormPage';
import { PatientDetailPage } from './pages/PatientDetailPage';
import { PatientHistoryPage } from './pages/PatientHistoryPage';
import { PatientPaymentOrdersPage } from './pages/PatientPaymentOrdersPage';
import CreatePaymentOrderPage from './pages/CreatePaymentOrderPage';
import PaymentOrderDetailPage from './pages/PaymentOrderDetailPage';
import { AppointmentsPage } from './pages/AppointmentsPage';
import { AppointmentFormPage } from './pages/AppointmentFormPage';
import { AppointmentDetailPage } from './pages/AppointmentDetailPage';
import { EmployeesPage } from './pages/EmployeesPage';
import { EmployeeDetailPage } from './pages/EmployeeDetailPage';
import { ServicesPage } from './pages/ServicesPage';
import CommissionsPage from './pages/CommissionsPage';
import { PaymentsAdminPage } from './pages/PaymentsAdminPage';
import { DebtsPage } from './pages/DebtsPage';
import { LeadsPage } from './pages/LeadsPage';
import { InvoicesPage } from './pages/InvoicesPage';
import { InventoryPage } from './pages/InventoryPage';
import { InventoryLayout } from './components/inventory/InventoryLayout';
import { PurchasesPage } from './pages/inventory/PurchasesPage';
import { PurchaseFormPage } from './pages/inventory/PurchaseFormPage';
import { PurchaseDetailPage } from './pages/inventory/PurchaseDetailPage';
import { StockAlertsPage } from './pages/inventory/StockAlertsPage';
import { ShoppingListPage } from './pages/inventory/ShoppingListPage';
import { SupplierReturnsPage } from './pages/inventory/SupplierReturnsPage';
import { SupplierReturnFormPage } from './pages/inventory/SupplierReturnFormPage';
import { SupplierReturnDetailPage } from './pages/inventory/SupplierReturnDetailPage';
import { StockCountsPage } from './pages/inventory/StockCountsPage';
import { StockCountFormPage } from './pages/inventory/StockCountFormPage';
import { StockCountDetailPage } from './pages/inventory/StockCountDetailPage';
import { StockFlowPage } from './pages/inventory/StockFlowPage';
import { ProductDetailPage } from './pages/ProductDetailPage';
import { ProductSalesPage } from './pages/productSales/ProductSalesPage';
import { ProductSaleFormPage } from './pages/productSales/ProductSaleFormPage';
import { ProductSaleDetailPage } from './pages/productSales/ProductSaleDetailPage';
import { DbPrivilegesPage } from './pages/DbPrivilegesPage';
import SettingsPage from './pages/SettingsPage';
import { StyleGuidePage } from './pages/StyleGuidePage';
import { DashboardPage } from './pages/DashboardPage';
import { ProfilePage } from './pages/ProfilePage';
import { AnalyticsPage } from './pages/analytics/AnalyticsPage';
import { LoginPage } from './pages/LoginPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { FirstLoginModal } from './components/FirstLoginModal';
import { VersionReloadOnNavigation } from './components/VersionReloadOnNavigation';
// Portal de Pacientes
import { PatientLoginPage, PatientDashboardPage, PatientChangePasswordPage } from './pages/patient';
import './styles/design-tokens.css';
import './styles/auth.css';
import './styles/dashboard.css';
import './styles/sidebar.css';
import './styles/controls.css';
import './styles/settings.css';
import './styles/commissions-page.css';
import './styles/product-sales.css';

// Wrapper interno para SystemSettingsProvider (necesita acceso a useAuth)
function SystemSettingsWrapper({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  return (
    <SystemSettingsProvider isAuthenticated={isAuthenticated}>
      {children}
    </SystemSettingsProvider>
  );
}

function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <PatientAuthProvider>
            <SystemSettingsWrapper>
              <Router>
                <VersionReloadOnNavigation />
                <Routes>
                  {/* Rutas del Portal de Pacientes */}
                  <Route path="/patient/login" element={<PatientLoginPage />} />
                  <Route
                    path="/patient/*"
                    element={
                      <ProtectedPatientRoute>
                        <PatientPortalRoutes />
                      </ProtectedPatientRoute>
                    }
                  />
  
                  {/* Rutas del Sistema de Staff */}
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="/reset-password" element={<ResetPasswordPage />} />
                  <Route
                    path="/*"
                    element={
                      <ProtectedRoute>
                        <DashboardLayout />
                      </ProtectedRoute>
                    }
                  />
                </Routes>
              </Router>
            </SystemSettingsWrapper>
          </PatientAuthProvider>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

// Rutas protegidas del Portal de Pacientes
function ProtectedPatientRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = usePatientAuth();

  if (isLoading) {
    return <div className="login-loading">Cargando...</div>;
  }

  if (!isAuthenticated) {
    return <Navigate to="/patient/login" replace />;
  }

  return <>{children}</>;
}

// Rutas del Portal de Pacientes
function PatientPortalRoutes() {
  return (
    <Routes>
      <Route path="dashboard" element={<PatientDashboardPage />} />
      <Route path="change-password" element={<PatientChangePasswordPage />} />
      <Route path="*" element={<Navigate to="/patient/dashboard" replace />} />
    </Routes>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <div className="login-loading">Cargando...</div>;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}


const IDLE_WARNING_MS = 60 * 1000; // advertencia 1 min antes (fijo)

function DashboardLayout() {
  const { user, logout, mustChangePassword, updateUser, modules } = useAuth();
  const { sessionTimeoutMs } = useSystemSettings();
  const { resolvedTheme, setMode } = useTheme();

  // El tema vive en el perfil (themeMode): si solo se cambiara localmente,
  // el próximo login volvería a aplicar el guardado.
  const handleToggleTheme = async () => {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark';
    setMode(next);
    try {
      updateUser(await authService.updateMe({ themeMode: next }));
    } catch {
      // el cambio visual ya se aplicó; se reintenta la próxima vez
    }
  };

  const roleName    = typeof user?.role === 'string' ? user.role : (user?.role?.name ?? '');
  const roleDisplay = typeof user?.role === 'string' ? user.role : (user?.role?.displayName ?? '');
  const isAdmin     = roleName === 'admin';
  // Contador e inventario sólo usan los módulos que les asigna Empleados -> Privilegios.
  const isLimitedRole = roleName === 'accountant' || roleName === 'inventory';
  // Inventario también puede ver Facturas (las de Productos): su inicio sigue siendo Inventario.
  const limitedHome = roleName === 'inventory' && modules.inventory.view ? '/inventory'
    : modules.invoices.view ? '/invoices' : modules.inventory.view ? '/inventory' : null;

  const { showWarning, getMsRemaining, extendSession } = useIdleTimeout({
    timeout:       sessionTimeoutMs,
    warningBefore: IDLE_WARNING_MS,
    onTimeout:     logout,
  });

  return (
    <>
      {mustChangePassword && <FirstLoginModal />}
      <div className="dashboard-layout">
        <Sidebar
          user={{ firstName: user?.firstName, lastName: user?.lastName, roleDisplay, photoUrl: user?.photoUrl }}
          navItems={NAV_ITEMS.filter(item => canAccessNav(item, roleName, modules))}
          onLogout={logout}
          onToggleTheme={handleToggleTheme}
          idle={isAdmin ? { getMsRemaining, timeout: sessionTimeoutMs } : undefined}
        />
        <main className="dashboard-main">
          <div className="dashboard-content">
            <Routes>
              <Route path="/invoices/*" element={modules.invoices.view ? <InvoicesPage /> : <Navigate to="/" replace />} />
              <Route path="/inventory" element={modules.inventory.view ? <InventoryLayout /> : <Navigate to="/" replace />}>
                <Route index element={<InventoryPage />} />
                <Route path="purchases" element={modules.inventory.purchases ? <PurchasesPage /> : <Navigate to="/inventory" replace />} />
                <Route path="purchases/new" element={modules.inventory.purchase ? <PurchaseFormPage /> : <Navigate to="/inventory" replace />} />
                <Route path="purchases/:id" element={modules.inventory.purchases ? <PurchaseDetailPage /> : <Navigate to="/inventory" replace />} />
                <Route path="alerts" element={<StockAlertsPage />} />
                <Route path="summary" element={<StockFlowPage />} />
                <Route path="shopping-list" element={<ShoppingListPage />} />
                <Route path="returns" element={modules.inventory.returns ? <SupplierReturnsPage /> : <Navigate to="/inventory" replace />} />
                <Route path="returns/new" element={modules.inventory.return ? <SupplierReturnFormPage /> : <Navigate to="/inventory" replace />} />
                <Route path="returns/:id" element={modules.inventory.returns ? <SupplierReturnDetailPage /> : <Navigate to="/inventory" replace />} />
                <Route path="counts" element={modules.inventory.counts ? <StockCountsPage /> : <Navigate to="/inventory" replace />} />
                <Route path="counts/new" element={modules.inventory.count ? <StockCountFormPage /> : <Navigate to="/inventory" replace />} />
                <Route path="counts/:id" element={modules.inventory.counts ? <StockCountDetailPage /> : <Navigate to="/inventory" replace />} />
                <Route path=":id" element={<ProductDetailPage />} />
              </Route>
              <Route path="/product-sales" element={modules.productSales.view ? <ProductSalesPage /> : <Navigate to="/" replace />} />
              <Route path="/product-sales/new" element={modules.productSales.sell ? <ProductSaleFormPage /> : <Navigate to={modules.productSales.view ? '/product-sales' : '/'} replace />} />
              <Route path="/product-sales/:id" element={modules.productSales.view ? <ProductSaleDetailPage /> : <Navigate to="/" replace />} />
              {isLimitedRole ? (
                <Route
                  path="*"
                  element={limitedHome ? <Navigate to={limitedHome} replace /> : (
                    <div className="alert alert-info">
                      Tu rol todavía no tiene módulos asignados. Pide al administrador que te los otorgue en Empleados → Privilegios.
                    </div>
                  )}
                />
              ) : (
                <>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/patients" element={<PatientsPage />} />
                  <Route path="/patients/:id" element={<PatientDetailPage />} />
                  <Route path="/patients/:id/edit" element={<PatientFormPage />} />
                  <Route path="/patients/:id/history" element={<PatientHistoryPage />} />
                  <Route path="/patients/:id/payment-orders" element={<PatientPaymentOrdersPage />} />
                  <Route path="/patients/:id/create-payment-order" element={<CreatePaymentOrderPage />} />
                  <Route path="/payment-orders/:id" element={<PaymentOrderDetailPage />} />
                  <Route path="/appointments" element={<AppointmentsPage />} />
                  <Route path="/appointments/new" element={<AppointmentFormPage />} />
                  <Route path="/appointments/:id" element={<AppointmentDetailPage />} />
                  <Route path="/appointments/:id/edit" element={<AppointmentFormPage />} />
                  <Route path="/services" element={<ServicesPage />} />
                  <Route path="/employees" element={<EmployeesPage />} />
                  <Route path="/employees/privileges" element={isAdmin ? <DbPrivilegesPage /> : <Navigate to="/" replace />} />
                  <Route path="/employees/:id" element={<EmployeeDetailPage />} />
                  <Route path="/commissions" element={<CommissionsPage />} />
                  <Route path="/payments" element={<PaymentsAdminPage />} />
                  <Route path="/debts" element={isAdmin ? <DebtsPage /> : <Navigate to="/" replace />} />
                  <Route path="/leads" element={isAdmin ? <LeadsPage /> : <Navigate to="/" replace />} />
                  <Route path="/profile" element={<ProfilePage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/analytics" element={<AnalyticsPage />} />
                  <Route path="/styleguide" element={<StyleGuidePage />} />
                </>
              )}
            </Routes>
          </div>
        </main>
      </div>

      {showWarning && (
        <IdleWarningModal
          getMsRemaining={getMsRemaining}
          warningMs={IDLE_WARNING_MS}
          onLogout={logout}
          onContinue={extendSession}
        />
      )}

    </>
  );
}

export default App;
