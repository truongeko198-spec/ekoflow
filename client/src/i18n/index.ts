import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import {
  applyDocumentLang,
  detectInitialLocale,
  getAppLocale,
  normalizeLocale,
  persistLocaleStorage,
  setActiveLocaleMemory,
  SUPPORTED_LOCALES,
  type AppLocale,
} from './localeState';

import viCommon from '../locales/vi/common.json';
import viAuth from '../locales/vi/auth.json';
import viShell from '../locales/vi/shell.json';
import viSettings from '../locales/vi/settings.json';
import viMail from '../locales/vi/mail.json';
import viChat from '../locales/vi/chat.json';
import viTasks from '../locales/vi/tasks.json';
import viApprovals from '../locales/vi/approvals.json';
import viSheets from '../locales/vi/sheets.json';
import viDocs from '../locales/vi/docs.json';
import viCalendar from '../locales/vi/calendar.json';
import viOkr from '../locales/vi/okr.json';
import viBase from '../locales/vi/base.json';
import viAttendance from '../locales/vi/attendance.json';
import viAdminWorkflow from '../locales/vi/adminWorkflow.json';
import viAdminAttendanceWizard from '../locales/vi/adminAttendanceWizard.json';
import viAdminPlatformOps from '../locales/vi/adminPlatformOps.json';
import viAdminDiagnostics from '../locales/vi/adminDiagnostics.json';
import viAdminConfig from '../locales/vi/adminConfig.json';
import viLingo from '../locales/vi/lingo.json';
import viAdminWebhooks from '../locales/vi/adminWebhooks.json';
import viBilling from '../locales/vi/billing.json';
import viAdminShell from '../locales/vi/adminShell.json';
import viContacts from '../locales/vi/contacts.json';
import viMoments from '../locales/vi/moments.json';
import viAdminVault from '../locales/vi/adminVault.json';
import viAdminEmail from '../locales/vi/adminEmail.json';
import viAdminAttendance from '../locales/vi/adminAttendance.json';
import viAdminOrg from '../locales/vi/adminOrg.json';

import enCommon from '../locales/en/common.json';
import enAuth from '../locales/en/auth.json';
import enShell from '../locales/en/shell.json';
import enSettings from '../locales/en/settings.json';
import enMail from '../locales/en/mail.json';
import enChat from '../locales/en/chat.json';
import enTasks from '../locales/en/tasks.json';
import enApprovals from '../locales/en/approvals.json';
import enSheets from '../locales/en/sheets.json';
import enDocs from '../locales/en/docs.json';
import enCalendar from '../locales/en/calendar.json';
import enOkr from '../locales/en/okr.json';
import enBase from '../locales/en/base.json';
import enAttendance from '../locales/en/attendance.json';
import enAdminWorkflow from '../locales/en/adminWorkflow.json';
import enAdminAttendanceWizard from '../locales/en/adminAttendanceWizard.json';
import enAdminPlatformOps from '../locales/en/adminPlatformOps.json';
import enAdminDiagnostics from '../locales/en/adminDiagnostics.json';
import enAdminConfig from '../locales/en/adminConfig.json';
import enLingo from '../locales/en/lingo.json';
import enAdminWebhooks from '../locales/en/adminWebhooks.json';
import enBilling from '../locales/en/billing.json';
import enAdminShell from '../locales/en/adminShell.json';
import enContacts from '../locales/en/contacts.json';
import enMoments from '../locales/en/moments.json';
import enAdminVault from '../locales/en/adminVault.json';
import enAdminEmail from '../locales/en/adminEmail.json';
import enAdminAttendance from '../locales/en/adminAttendance.json';
import enAdminOrg from '../locales/en/adminOrg.json';

import zhCommon from '../locales/zh/common.json';
import zhAuth from '../locales/zh/auth.json';
import zhShell from '../locales/zh/shell.json';
import zhSettings from '../locales/zh/settings.json';
import zhMail from '../locales/zh/mail.json';
import zhChat from '../locales/zh/chat.json';
import zhTasks from '../locales/zh/tasks.json';
import zhApprovals from '../locales/zh/approvals.json';
import zhSheets from '../locales/zh/sheets.json';
import zhDocs from '../locales/zh/docs.json';
import zhCalendar from '../locales/zh/calendar.json';
import zhOkr from '../locales/zh/okr.json';
import zhBase from '../locales/zh/base.json';
import zhAttendance from '../locales/zh/attendance.json';
import zhAdminWorkflow from '../locales/zh/adminWorkflow.json';
import zhAdminAttendanceWizard from '../locales/zh/adminAttendanceWizard.json';
import zhAdminPlatformOps from '../locales/zh/adminPlatformOps.json';
import zhAdminDiagnostics from '../locales/zh/adminDiagnostics.json';
import zhAdminConfig from '../locales/zh/adminConfig.json';
import zhLingo from '../locales/zh/lingo.json';
import zhAdminWebhooks from '../locales/zh/adminWebhooks.json';
import zhBilling from '../locales/zh/billing.json';
import zhAdminShell from '../locales/zh/adminShell.json';
import zhContacts from '../locales/zh/contacts.json';
import zhMoments from '../locales/zh/moments.json';
import zhAdminVault from '../locales/zh/adminVault.json';
import zhAdminEmail from '../locales/zh/adminEmail.json';
import zhAdminAttendance from '../locales/zh/adminAttendance.json';
import zhAdminOrg from '../locales/zh/adminOrg.json';

export const resources = {
  vi: {
    common: viCommon,
    auth: viAuth,
    shell: viShell,
    settings: viSettings,
    mail: viMail,
    chat: viChat,
    tasks: viTasks,
    approvals: viApprovals,
    sheets: viSheets,
    docs: viDocs,
    calendar: viCalendar,
    okr: viOkr,
    base: viBase,
    attendance: viAttendance,
    adminWorkflow: viAdminWorkflow,
    adminAttendanceWizard: viAdminAttendanceWizard,
    adminPlatformOps: viAdminPlatformOps,
    adminDiagnostics: viAdminDiagnostics,
    adminConfig: viAdminConfig,
    lingo: viLingo,
    adminWebhooks: viAdminWebhooks,
    billing: viBilling,
    adminShell: viAdminShell,
    contacts: viContacts,
    moments: viMoments,
    adminVault: viAdminVault,
    adminEmail: viAdminEmail,
    adminAttendance: viAdminAttendance,
    adminOrg: viAdminOrg,
  },
  en: {
    common: enCommon,
    auth: enAuth,
    shell: enShell,
    settings: enSettings,
    mail: enMail,
    chat: enChat,
    tasks: enTasks,
    approvals: enApprovals,
    sheets: enSheets,
    docs: enDocs,
    calendar: enCalendar,
    okr: enOkr,
    base: enBase,
    attendance: enAttendance,
    adminWorkflow: enAdminWorkflow,
    adminAttendanceWizard: enAdminAttendanceWizard,
    adminPlatformOps: enAdminPlatformOps,
    adminDiagnostics: enAdminDiagnostics,
    adminConfig: enAdminConfig,
    lingo: enLingo,
    adminWebhooks: enAdminWebhooks,
    billing: enBilling,
    adminShell: enAdminShell,
    contacts: enContacts,
    moments: enMoments,
    adminVault: enAdminVault,
    adminEmail: enAdminEmail,
    adminAttendance: enAdminAttendance,
    adminOrg: enAdminOrg,
  },
  zh: {
    common: zhCommon,
    auth: zhAuth,
    shell: zhShell,
    settings: zhSettings,
    mail: zhMail,
    chat: zhChat,
    tasks: zhTasks,
    approvals: zhApprovals,
    sheets: zhSheets,
    docs: zhDocs,
    calendar: zhCalendar,
    okr: zhOkr,
    base: zhBase,
    attendance: zhAttendance,
    adminWorkflow: zhAdminWorkflow,
    adminAttendanceWizard: zhAdminAttendanceWizard,
    adminPlatformOps: zhAdminPlatformOps,
    adminDiagnostics: zhAdminDiagnostics,
    adminConfig: zhAdminConfig,
    lingo: zhLingo,
    adminWebhooks: zhAdminWebhooks,
    billing: zhBilling,
    adminShell: zhAdminShell,
    contacts: zhContacts,
    moments: zhMoments,
    adminVault: zhAdminVault,
    adminEmail: zhAdminEmail,
    adminAttendance: zhAdminAttendance,
    adminOrg: zhAdminOrg,
  },
} as const;

function syncDesktopLocale(loc: AppLocale) {
  try {
    if (typeof window !== 'undefined' && window.ekoflowDesktop?.setLocale) {
      window.ekoflowDesktop.setLocale(loc).catch(() => {
        /* ignore desktop IPC error outside Electron runtime */
      });
    }
  } catch {
    /* ignore */
  }
}

const initialLocale = detectInitialLocale();
setActiveLocaleMemory(initialLocale);
applyDocumentLang(initialLocale);
syncDesktopLocale(initialLocale);

if (!i18next.isInitialized) {
  void i18next.use(initReactI18next).init({
    resources: resources as any,
    lng: initialLocale,
    fallbackLng: 'vi',
    supportedLngs: ['vi', 'en', 'zh'],
    defaultNS: 'common',
    fallbackNS: 'common',
    interpolation: {
      escapeValue: false,
    },
    react: {
      useSuspense: false,
    },
  });
}

export function setAppLocale(raw: string | AppLocale): AppLocale {
  const next: AppLocale = normalizeLocale(raw) || 'vi';
  setActiveLocaleMemory(next);
  persistLocaleStorage(next);
  applyDocumentLang(next);
  syncDesktopLocale(next);
  if (i18next.language !== next) {
    void i18next.changeLanguage(next);
  }
  return next;
}

export { getAppLocale, normalizeLocale, SUPPORTED_LOCALES, type AppLocale };
export default i18next;
