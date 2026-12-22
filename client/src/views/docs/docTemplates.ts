import type { DocBlock } from '../../types';
import i18n from '../../i18n';

export interface DocStarterTemplate {
  key: string;
  readonly label: string;
  readonly subtitle: string;
  doc_type: 'note' | 'wiki';
  location_space: 'drive' | 'wiki';
  readonly folder: string;
  readonly title: string;
  accent: string;
  readonly blocks: DocBlock[];
}

// Text getters resolve against the active language on each access.
export const DOC_STARTER_TEMPLATES: DocStarterTemplate[] = [
  {
    key: 'todo',
    get label() { return i18n.t('docs:templates.todo.label'); },
    get subtitle() { return i18n.t('docs:templates.todo.subtitle'); },
    doc_type: 'note',
    location_space: 'drive',
    get folder() { return i18n.t('docs:templates.todo.folder'); },
    get title() { return i18n.t('docs:templates.todo.title'); },
    accent: '#0052FF',
    get blocks(): DocBlock[] {
      return [
        { id: 'td1', type: 'h2', text: i18n.t('docs:templates.todo.heading') },
        { id: 'td2', type: 'todo', text: i18n.t('docs:templates.todo.item1'), checked: false },
        { id: 'td3', type: 'todo', text: i18n.t('docs:templates.todo.item2'), checked: false },
        { id: 'td4', type: 'callout', text: i18n.t('docs:templates.todo.tip') },
      ];
    },
  },
  {
    key: 'weekly',
    get label() { return i18n.t('docs:templates.weekly.label'); },
    get subtitle() { return i18n.t('docs:templates.weekly.subtitle'); },
    doc_type: 'wiki',
    location_space: 'wiki',
    get folder() { return i18n.t('docs:templates.weekly.folder'); },
    get title() { return i18n.t('docs:templates.weekly.title'); },
    accent: '#0E9F6E',
    get blocks(): DocBlock[] {
      return [
        { id: 'wk1', type: 'h2', text: i18n.t('docs:templates.weekly.heading1') },
        {
          id: 'wk2',
          type: 'table',
          text: i18n.t('docs:templates.weekly.tableCaption'),
          rows: [
            [
              i18n.t('docs:templates.weekly.colItem'),
              i18n.t('docs:templates.weekly.colOwner'),
              i18n.t('docs:templates.weekly.colStatus'),
            ],
            [
              i18n.t('docs:templates.weekly.row1Item'),
              i18n.t('docs:templates.weekly.row1Owner'),
              i18n.t('docs:templates.weekly.row1Status'),
            ],
            [
              i18n.t('docs:templates.weekly.row2Item'),
              i18n.t('docs:templates.weekly.row2Owner'),
              i18n.t('docs:templates.weekly.row2Status'),
            ],
          ],
        },
        { id: 'wk3', type: 'h2', text: i18n.t('docs:templates.weekly.heading2') },
        { id: 'wk4', type: 'bullet', text: i18n.t('docs:templates.weekly.bullet') },
      ];
    },
  },
  {
    key: 'plan',
    get label() { return i18n.t('docs:templates.plan.label'); },
    get subtitle() { return i18n.t('docs:templates.plan.subtitle'); },
    doc_type: 'wiki',
    location_space: 'wiki',
    get folder() { return i18n.t('docs:templates.plan.folder'); },
    get title() { return i18n.t('docs:templates.plan.title'); },
    accent: '#7C3AED',
    get blocks(): DocBlock[] {
      return [
        { id: 'pl1', type: 'h1', text: i18n.t('docs:templates.plan.heading') },
        { id: 'pl2', type: 'p', text: i18n.t('docs:templates.plan.intro') },
        {
          id: 'pl3',
          type: 'columns',
          text: '',
          columns: [i18n.t('docs:templates.plan.colGoals'), i18n.t('docs:templates.plan.colResources')],
        },
        { id: 'pl4', type: 'todo', text: i18n.t('docs:templates.plan.todo'), checked: false },
      ];
    },
  },
  {
    key: 'sop',
    get label() { return i18n.t('docs:templates.sop.label'); },
    get subtitle() { return i18n.t('docs:templates.sop.subtitle'); },
    doc_type: 'wiki',
    location_space: 'wiki',
    folder: 'SOP',
    get title() { return i18n.t('docs:templates.sop.title'); },
    accent: '#D97706',
    get blocks(): DocBlock[] {
      return [
        { id: 'sp1', type: 'h1', text: i18n.t('docs:templates.sop.heading') },
        { id: 'sp2', type: 'p', text: i18n.t('docs:templates.sop.intro') },
        {
          id: 'sp3',
          type: 'toggle',
          text: i18n.t('docs:templates.sop.toggle'),
          open: true,
          childrenText: i18n.t('docs:templates.sop.toggleBody'),
        },
      ];
    },
  },
];
