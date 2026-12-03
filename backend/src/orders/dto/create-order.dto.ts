import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class CreateOrderDto {
  @ApiProperty({ example: 1, description: '客户 ID' })
  @IsInt()
  customerId: number;

  @ApiProperty({ example: 12.5, description: '重量（kg）' })
  @IsNumber()
  @Min(0)
  weight: number;

  @ApiProperty({ example: 0.08, description: '体积（m³）' })
  @IsNumber()
  @Min(0)
  volume: number;

  @ApiPropertyOptional({
    example: 1,
    description: '优先级，越大越优先',
    default: 0,
  })
  @IsOptional()
  @IsInt()
  priority?: number;

  @ApiPropertyOptional({ example: 540, description: '订单最早可收货时间（分钟，0=00:00）' })
  @IsOptional() @IsInt() @Min(0) @Max(1440)
  deliveryWindowStart?: number | null;

  @ApiPropertyOptional({ example: 720, description: '订单最晚要求送达时间（分钟，0=00:00）' })
  @IsOptional() @IsInt() @Min(0) @Max(1440)
  deliveryWindowEnd?: number | null;
}

export class UpdateOrderDto {
  @IsOptional() @IsInt() customerId?: number;
  @IsOptional() @IsNumber() @Min(0) weight?: number;
  @IsOptional() @IsNumber() @Min(0) volume?: number;
  @IsOptional() @IsInt() priority?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1440) deliveryWindowStart?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(1440) deliveryWindowEnd?: number | null;
}
