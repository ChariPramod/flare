import type { ReactNode } from 'react';
import { Card } from './ds/card';
import { PageBody } from './ds/page-layout';
import { Skeleton, SkeletonRow } from './ds/skeleton';
import styles from './shell-skeleton.module.css';
import shell from './dashboard.module.css';

const navigation = [84, 112, 96, 104, 120, 72];

export function ShellSkeleton({
  collapsed,
  visible,
  children,
}: {
  collapsed: boolean;
  visible: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={shell.shell} data-waiting="" data-collapsed={collapsed || undefined}>
      <div className={shell.sidebar}>
        {visible && (
          <div className={styles.panel}>
            <div className={styles.brand}>
              <Skeleton width={28} height={28} />
              {!collapsed && <Skeleton shape="text" width={56} />}
            </div>
            <Skeleton width="100%" height={36} />
            {!collapsed && <Skeleton width="100%" height={36} />}
            <Skeleton width="100%" height={40} />
            <div className={styles.rows}>
              {navigation.map((width) => (
                <div key={width}>
                  <Skeleton width={16} height={16} />
                  {!collapsed && <Skeleton shape="text" width={width} />}
                </div>
              ))}
            </div>
            <Skeleton
              shape={collapsed ? 'circle' : 'block'}
              width={collapsed ? 32 : '100%'}
              height={collapsed ? 32 : 92}
              className={styles.person}
            />
          </div>
        )}
      </div>
      <div className={shell.main}>
        <div className={shell.topbar}>
          {visible && (
            <div className={styles.crumbs}>
              <Skeleton shape="text" width={180} />
            </div>
          )}
        </div>
        <div className={shell.content}>
          {visible && (
            <PageBody className={styles.page}>
              <div className={styles.heading}>
                <Skeleton width={200} height={24} />
                <Skeleton shape="text" width={320} />
              </div>
              <Card>
                {navigation.map((width) => (
                  <SkeletonRow key={width} />
                ))}
              </Card>
            </PageBody>
          )}
          {children}
        </div>
      </div>
      <span role="status" className="visually-hidden">
        {visible && 'Loading your workspace'}
      </span>
    </div>
  );
}
