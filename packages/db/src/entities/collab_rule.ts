import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Host } from './host.js';

@Entity('collab_rule')
@Unique('collab_rule_tenantid_id_key', ['tenantId', 'id'])
@Unique('collab_rule_tenantid_key', ['tenantId'])
@Check('collab_rule_budget_check', `"minBudgetInr" >= 0`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'collab_rule_tenant_fkey' })
@ForeignKey(() => Host, ['tenantId', 'routeToHostId'], ['tenantId', 'id'], {
  name: 'collab_rule_routetohostid_fkey',
})
export class CollabRule {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'collab_rule_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('integer') minBudgetInr!: number;
  @Column('text', { array: true }) blockedCategories!: string[];
  @Column('text', { array: true }) allowedDeliverables!: string[];
  @Column('uuid') routeToHostId!: string;
  @Column('text', { nullable: true }) rateCardUrl!: string | null;
  @Column('text', { nullable: true }) mediaKitUrl!: string | null;
}
