import React from 'react';
import { ActionItemsView } from '../actions';
import { TabHeader } from '../../src/components/ui';

/** Actions tab: what's assigned to you and what you're waiting on, as action cards. */
export default function ActionsTab() {
  return (
    <ActionItemsView
      header={({ assigned, waiting }) => (
        <TabHeader
          title="Actions"
          detail={
            assigned === null
              ? null
              : `${assigned ? `${assigned} assigned to you` : 'Nothing assigned to you'}${waiting ? ` · waiting on others for ${waiting}` : ''}`
          }
        />
      )}
    />
  );
}
