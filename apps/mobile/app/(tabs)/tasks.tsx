import React from 'react';
import { ActionItemsView } from '../actions';
import { TabHeader } from '../../src/components/ui';
import { TwoPane } from '../../src/layout/TwoPane';

/** Actions tab: what's assigned to you and what you're waiting on, as action cards (opened beside the list on wide windows). */
export default function ActionsTab() {
  return (
    <TwoPane paneKey="tasks" emptyIcon="check-square" emptyTitle="Nothing open" emptyBody="Pick an action item to see it in its conversation here.">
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
    </TwoPane>
  );
}
