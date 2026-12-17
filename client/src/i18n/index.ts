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
import viAdminOrg from '../locales/vi/adminOrg.json';
import viCalls from '../locales/vi/calls.json';
import viDrive from '../locales/vi/drive.json';
import viAdminSectionsA from '../locales/vi/adminSectionsA.json';
import viAdminSectionsB from '../locales/vi/adminSectionsB.json';
import viBaseExtra from '../locales/vi/baseExtra.json';
import viChatExtra from '../locales/vi/chatExtra.json';
import viMailTasks from '../locales/vi/mailTasks.json';
import viDocsWorkflow from '../locales/vi/docsWorkflow.json';
import viHome from '../locales/vi/home.json';
import viSocial from '../locales/vi/social.json';
import viModalsA from '../locales/vi/modalsA.json';
import viModalsB from '../locales/vi/modalsB.json';
import viRuntime from '../locales/vi/runtime.json';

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
import enAdminOrg from '../locales/en/adminOrg.json';
import enCalls from '../locales/en/calls.json';
import enDrive from '../locales/en/drive.json';
import enAdminSectionsA from '../locales/en/adminSectionsA.json';
import enAdminSectionsB from '../locales/en/adminSectionsB.json';
import enBaseExtra from '../locales/en/baseExtra.json';
import enChatExtra from '../locales/en/chatExtra.json';
import enMailTasks from '../locales/en/mailTasks.json';
import enDocsWorkflow from '../locales/en/docsWorkflow.json';
import enHome from '../locales/en/home.json';
import enSocial from '../locales/en/social.json';
import enModalsA from '../locales/en/modalsA.json';
import enModalsB from '../locales/en/modalsB.json';
import enRuntime from '../locales/en/runtime.json';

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
import zhAdminOrg from '../locales/zh/adminOrg.json';
import zhCalls from '../locales/zh/calls.json';
import zhDrive from '../locales/zh/drive.json';
import zhAdminSectionsA from '../locales/zh/adminSectionsA.json';
import zhAdminSectionsB from '../locales/zh/adminSectionsB.json';
import zhBaseExtra from '../locales/zh/baseExtra.json';
import zhChatExtra from '../locales/zh/chatExtra.json';
import zhMailTasks from '../locales/zh/mailTasks.json';
import zhDocsWorkflow from '../locales/zh/docsWorkflow.json';
import zhHome from '../locales/zh/home.json';
import zhSocial from '../locales/zh/social.json';
import zhModalsA from '../locales/zh/modalsA.json';
import zhModalsB from '../locales/zh/modalsB.json';
import zhRuntime from '../locales/zh/runtime.json';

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
    adminOrg: viAdminOrg,
    calls: viCalls,
    drive: viDrive,
    adminSectionsA: viAdminSectionsA,
    adminSectionsB: viAdminSectionsB,
    baseExtra: viBaseExtra,
    chatExtra: viChatExtra,
    mailTasks: viMailTasks,
    docsWorkflow: viDocsWorkflow,
    home: viHome,
    social: viSocial,
    modalsA: viModalsA,
    modalsB: viModalsB,
    runtime: viRuntime,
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
    adminOrg: enAdminOrg,
    calls: enCalls,
    drive: enDrive,
    adminSectionsA: enAdminSectionsA,
    adminSectionsB: enAdminSectionsB,
    baseExtra: enBaseExtra,
    chatExtra: enChatExtra,
    mailTasks: enMailTasks,
    docsWorkflow: enDocsWorkflow,
    home: enHome,
    social: enSocial,
    modalsA: enModalsA,
    modalsB: enModalsB,
    runtime: enRuntime,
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
    adminOrg: zhAdminOrg,
    calls: zhCalls,
    drive: zhDrive,
    adminSectionsA: zhAdminSectionsA,
    adminSectionsB: zhAdminSectionsB,
    baseExtra: zhBaseExtra,
    chatExtra: zhChatExtra,
    mailTasks: zhMailTasks,
    docsWorkflow: zhDocsWorkflow,
    home: zhHome,
    social: zhSocial,
    modalsA: zhModalsA,
    modalsB: zhModalsB,
    runtime: zhRuntime,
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
