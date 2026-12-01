import { Column, Entity, PrimaryColumn, Unique } from 'typeorm';

@Entity('tenant')
@Unique('tenant_slug_key', ['slug'])
export class Tenant {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'tenant_pkey' }) id!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text') name!: string;
  @Column('text') slug!: string;
  @Column('text', { default: 'Asia/Kolkata' }) timezone!: string;
}
