import { task } from 'hardhat/config';
import { definePlugin } from 'hardhat/plugins';
import type { HardhatPlugin } from 'hardhat/types/plugins';

const ghostTasks: HardhatPlugin = definePlugin({
  id: 'ghost-swap-tasks',
  tasks: [
    task('accounts', 'Prints the accounts exposed by the selected network')
      .setAction(() => import('./actions/accounts.js'))
      .build(),
  ],
});

export default ghostTasks;
