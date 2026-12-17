import i18next from '../../i18n';
import type { DocBlock } from '../../types';

export interface DocStarterTemplate {
  key: string;
  label: string;
  subtitle: string;
  doc_type: 'note' | 'wiki';
  location_space: 'drive' | 'wiki';
  folder: string;
  title: string;
  accent: string;
  blocks: DocBlock[];
}

export const DOC_STARTER_TEMPLATES: DocStarterTemplate[] = [
  {
    key: 'todo',
    get label() {
      return i18next.t('docsWorkflow:docTemplates.todo.label');
    },
    get subtitle() {
      return i18next.t('docsWorkflow:docTemplates.todo.subtitle');
    },
    doc_type: 'note',
    location_space: 'drive',
    get folder() {
      return i18next.t('docsWorkflow:docTemplates.todo.folder');
    },
    get title() {
      return i18next.t('docsWorkflow:docTemplates.todo.title');
    },
    accent: '#0052FF',
    get blocks(): DocBlock[] {
      return [
        { id: 'td1', type: 'h2', text: i18next.t('docsWorkflow:docTemplates.todo.h2') },
        { id: 'td2', type: 'todo', text: i18next.t('docsWorkflow:docTemplates.todo.todo1'), checked: false },
        { id: 'td3', type: 'todo', text: i18next.t('docsWorkflow:docTemplates.todo.todo2'), checked: false },
        { id: 'td4', type: 'callout', text: i18next.t('docsWorkflow:docTemplates.todo.callout') },
      ];
    },
  },
  {
    key: 'weekly',
    get label() {
      return i18next.t('docsWorkflow:docTemplates.weekly.label');
    },
    get subtitle() {
      return i18next.t('docsWorkflow:docTemplates.weekly.subtitle');
    },
    doc_type: 'wiki',
    location_space: 'wiki',
    get folder() {
      return i18next.t('docsWorkflow:docTemplates.weekly.folder');
    },
    get title() {
      return i18next.t('docsWorkflow:docTemplates.weekly.title');
    },
    accent: '#0E9F6E',
    get blocks(): DocBlock[] {
      return [
        { id: 'wk1', type: 'h2', text: i18next.t('docsWorkflow:docTemplates.weekly.h2Done') },
        {
          id: 'wk2',
          type: 'table',
          text: i18next.t('docsWorkflow:docTemplates.weekly.tableText'),
          rows: [
            [
              i18next.t('docsWorkflow:docTemplates.weekly.colItem'),
              i18next.t('docsWorkflow:docTemplates.weekly.colOwner'),
              i18next.t('docsWorkflow:docTemplates.weekly.colStatus'),
            ],
            [
              i18next.t('docsWorkflow:docTemplates.weekly.row1Item'),
              i18next.t('docsWorkflow:docTemplates.weekly.row1Owner'),
              i18next.t('docsWorkflow:docTemplates.weekly.row1Status'),
            ],
            [
              i18next.t('docsWorkflow:docTemplates.weekly.row2Item'),
              i18next.t('docsWorkflow:docTemplates.weekly.row2Owner'),
              i18next.t('docsWorkflow:docTemplates.weekly.row2Status'),
            ],
          ],
        },
        { id: 'wk3', type: 'h2', text: i18next.t('docsWorkflow:docTemplates.weekly.h2Blockers') },
        { id: 'wk4', type: 'bullet', text: i18next.t('docsWorkflow:docTemplates.weekly.bullet') },
      ];
    },
  },
  {
    key: 'plan',
    get label() {
      return i18next.t('docsWorkflow:docTemplates.plan.label');
    },
    get subtitle() {
      return i18next.t('docsWorkflow:docTemplates.plan.subtitle');
    },
    doc_type: 'wiki',
    location_space: 'wiki',
    get folder() {
      return i18next.t('docsWorkflow:docTemplates.plan.folder');
    },
    get title() {
      return i18next.t('docsWorkflow:docTemplates.plan.title');
    },
    accent: '#7C3AED',
    get blocks(): DocBlock[] {
      return [
        { id: 'pl1', type: 'h1', text: i18next.t('docsWorkflow:docTemplates.plan.h1') },
        { id: 'pl2', type: 'p', text: i18next.t('docsWorkflow:docTemplates.plan.p') },
        {
          id: 'pl3',
          type: 'columns',
          text: '',
          columns: [
            i18next.t('docsWorkflow:docTemplates.plan.colLeft'),
            i18next.t('docsWorkflow:docTemplates.plan.colRight'),
          ],
        },
        { id: 'pl4', type: 'todo', text: i18next.t('docsWorkflow:docTemplates.plan.todo'), checked: false },
      ];
    },
  },
  {
    key: 'sop',
    get label() {
      return i18next.t('docsWorkflow:docTemplates.sop.label');
    },
    get subtitle() {
      return i18next.t('docsWorkflow:docTemplates.sop.subtitle');
    },
    doc_type: 'wiki',
    location_space: 'wiki',
    get folder() {
      return i18next.t('docsWorkflow:docTemplates.sop.folder');
    },
    get title() {
      return i18next.t('docsWorkflow:docTemplates.sop.title');
    },
    accent: '#D97706',
    get blocks(): DocBlock[] {
      return [
        { id: 'sp1', type: 'h1', text: i18next.t('docsWorkflow:docTemplates.sop.h1') },
        { id: 'sp2', type: 'p', text: i18next.t('docsWorkflow:docTemplates.sop.p') },
        {
          id: 'sp3',
          type: 'toggle',
          text: i18next.t('docsWorkflow:docTemplates.sop.toggleText'),
          open: true,
          childrenText: i18next.t('docsWorkflow:docTemplates.sop.toggleChildren'),
        },
      ];
    },
  },
];
