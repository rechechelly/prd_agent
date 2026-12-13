---
name: workbook-analysis
description: 从在线工作簿或文档表格取数，按唯一键关联同一工作簿或跨文件的表，按时间、供应商或业务分组，核算折扣、占比及合计，编写和验证公式，生成数据报告或交叉汇总工作表。
---

# 工作簿统计与报表

先确定用户希望在对话中看答案、在现有工作表填写结果、生成报告文档，还是新增汇总工作表。只提问时直接答复。工作簿选区提供源数据。用户指定写入范围时遵守该范围。用户只要求新增一个指标时，根据表头识别源列，根据数据行和现有布局选择结果列与公式填充范围，保留已有内容。创建报告时将统计结果写进指定的报告，源明细继续作为核对依据。

## 从源表计算

- 当前文件上下文的 `sheets` 已提供工作表 ID、尺寸和 `first_row`。据此确定列和范围后，第一步直接统计。需要同时展示编码和名称时，将两列同时放入 `group_by`。遇到多层表头、尾部小计或单位不明时，只抽读需要辨认的几行；仅在样本中未见的名称不能标为空。
- 用 `read_online_file({id,sheet,range,query})` 直接对该范围计算。用户指定记录状态时，各期、各分组及合计均带相同状态条件。核对 warnings，混合状态可能造成重复计入。筛选、分组、指标与排名写在 `query` 对象内。按用户需要的每行结果选择 `group_by` 维度。例如每个地区一行时，将地区列放在 `group_by`，用于查价的商品编码放在 `lookup` 的关联键中。日期按报告期起点（含）和下一期起点（不含）筛选，再按实际需要的月、季或年分组。期中生效的折扣放在相应指标的 `adjustments`，只有满足条件的源行乘系数。
- 原价、实付和各项业务成本可以在同一查询中分别定义为具名指标。用 `calculated` 引用指标做四则运算。占比使用 `divide` 和 `percent:true`；总占比取总分子除以总分母。业务构成列的和可与全平台列核对，避免将总金额和它的组成部分再次相加。
- 对分组排名，在同一查询加 `top:{"metric":"销售额","limit":5}`，指标名称对应本次定义的 `sum` 或 `count`。逐行金额取 `rows`，逐行占全部的百分数取同下标的 `top.row_share_percent`。入选合计和占比取 `top.subtotal` 和 `top.share_percent`，分母为 `top.total`。一次排名里要同时引用前二和前五时，分别取 `top.cumulative[1]` 和 `top.cumulative[4]` 的累计值。去重后的全部参与组数量取 `top.group_count`。用 `list` 可以把排名和业务构成一起查出。
- 列示每月实付和合计时，默认按月分组，使用 `rounding:"group"` 让合计等于所列月金额之和。若指定期末才舍入，使用 `"final"` 并注明口径。同一实付指标涵盖全部适用期间。没有返回的期间标为无记录，返回的 0 保留为 0。

跨表统计时用同一个读取工具。主表用 `id,sheet,range` 或 `id,table,range`，关联表写在 `query.lookup`。两个范围首行都作表头。`key` 和 `foreign_key` 分别是主表和关联表的匹配列，优先各用本表的 `@表头`。表头重复时指定实际列字母。主表数据用原列号，关联表用 `lookup.B`、`lookup.C` 等原列号。主表可有重复编码，关联表的编码须唯一，缺价或重复时先核对对应记录。同名 Sheet 按所属文件 ID 区分，多组核对可用一次 read_online_file 的 list。按每项返回的 id 和 lookup.id 识别主表和关联表。

例如主表 A:B 为编码、数量，另一个文件的“价目”表 A:C 为编码、类别、单价。按类别统计金额可用以下查询。

```json
{"id":"主文件ID","table":"T1","range":"A1:B100","query":{"lookup":{"id":"价目文件ID","sheet":"价目","range":"A1:C50","key":"@编码","foreign_key":"@编码"},"group_by":[{"column":"lookup.B"}],"metrics":[{"name":"金额","op":"sum","column":"B","multiply_by":"lookup.C"}]}}
```

例如，若 A 为日期、B 为区域、D 为销售额、E 为退货金额，查询各区域 1 月退货率的参数如下。按实际文件替换 ID、范围和列。

```json
{"id":"文件ID","sheet":"销售明细","range":"A1:E80","query":{"where":[{"column":"A","op":"gte","value":"2026-01-01"},{"column":"A","op":"lt","value":"2026-02-01"}],"group_by":[{"column":"B"}],"metrics":[{"name":"销售额","op":"sum","column":"D"},{"name":"退货额","op":"sum","column":"E"}],"calculated":[{"name":"退货率","op":"divide","left":"退货额","right":"销售额","percent":true}]}}
```

## 交付

- 正文只解读题目所问的期间和维度。每个数值都从工具结果按“期间、分组、指标”取回，再连同标签写入正文。比较两期的金额、增幅或倍数时，先取得相同指标、相同分组、相同时间粒度的两行及计算结果；缺任一项就省略这项延伸解读。月度行只能说明该月。归因到具体业务或供应商时同样核对对应分组。
- 用户要求新增汇总 Sheet 时，向 `edit_online_table` 提交一个 `query_to_sheet` 操作，传源 `sheet`、`range`、`query` 和新表 `name`。该操作会自动创建目标工作表并写入结果。要核对已用表名，调用 `read_online_file({id})` 查看 `sheets`。跨 Sheet、跨工作簿或关联文档表格时，沿用读取统计的 `query.lookup`。要把一个维度横向展开时，使用两个分组维度、一个求和或计数指标，在操作顶层传 `pivot_column`，如主表的 `A` 或关联表的 `lookup.B`。工具会写入本次统计快照，并计算右侧和底部合计。直接取 reports 的 totals、range 和 total_row，无需猜测合计坐标。行列组合过多时，保留分组明细或按用户所需期间筛选后再展开。
- 跨月报表用实际表名直接引用，每张月表各提交一次横向 fill_range，放在同一批 operations 中。多期间独立统计用一次 read_online_file 的 list 批量查，月份为 1 至 12 的数字时按数值过滤，不按日期分组。
- 用户要可以随原数据变化而重算的结果时，使用 `edit_online_table({id,base_version,operations})`。每项操作用 `sheet` 指定工作表，离散公式放进 `set_cells.cells`，如 `{"cell":"C2","formula":"=A2*B2"}`。同规律区域用 `fill_range`，可和增删行列一起提交。例如 `{"op":"fill_range","sheet":"销售明细","range":"F2:F200","formula":"=ROUND((C2*D2-E2)*$H$1,2)"}` 按行计算，汇率一直取 H1。矩形区域也只传左上角的公式，引擎会按行和列平移相对引用。填充不会改变表名。每行引用不同来源 Sheet 时，每个来源单独横向填充一行并锁定源列。需要保留已填内容时加 `only_empty:true`。用下方的 return_ranges 返回边界格和总计。
- 同一 `fill_range` 可用 `value:"待审核"` 重复文本，用 `series:{"start":100,"step":-5}` 生成等差数列，或用 `series:{"values":["早班","晚班"]}` 周期重复。单行默认向右，其余区域默认向下，可用 `axis:"column"`（向右）或 `axis:"row"`（向下）指定序列方向。

- 用 `read_online_file` 查看 `merges`。读取合并区内任一格会带回左上格的数据。工作簿与文档内表格均用 `merge_cells` 和 `unmerge_cells`，分别传 `sheet` 或 `table` 及 `range`。例如 `{"op":"merge_cells","sheet":"汇总","range":"A1:D1"}`，取消时可传 `"range":"B1"`。工作簿仅在允许丢弃非左上格的已有值时加 `discard_covered:true`。文档合并会将富文本按顺序移入左上格。

## 一次计算和验收

- 只问跨格运算时，用 `read_online_file` 传 `{"id":"文件ID","sheet":"经营","evaluate":[{"name":"毛利率","formula":"=IF(B2=0,0,(B2-C2)/B2)"}]}`。按名称取 results。一次传多项试算，遇到 error 按 hint 拆为辅助列，避免循环试探语法，不能把空值当零。分组和跨文件关联继续使用 query。跨文件静态参数用 `{"op":"copy_values","source":{"id":"来源文件ID","sheet":"价目","range":"A1:G13"},"sheet":"结果","cell":"J1"}`，连同表头复制到用户要求的结果表空白辅助区，源 A:G 对应 J:P。按唯一键和源列次序取价，避免手抄。报价场景按供应商各用一列公式计算有效报价，无资格用空字符串。再以 COUNT 判断有无有效数值，MIN 取最低价，MATCH 按优先顺序取首个最低价。
- 新工作簿用 `write_online_file` 传 parent_id、title、type 为 spreadsheet 和 operations，初始表 Sheet1 可 rename_sheet。已有工作簿用 `edit_online_table`。两者都可在 operations 同级传 `"return_ranges":[{"sheet":"经营","range":"B14:D14"}],"assertions":[{"sheet":"经营","formula":"=ABS(D14-SUM(D2:D13))<0.005","message":"全年毛利与逐月合计不符"}]`。取最终表名和地址。回执 calculation 汇报公式数和通过的校验数，results 返回关键格。成功后直接用回执作答。失败时根据坐标修正整批，用原版本重试。
- 用独立来源交叉核算。按相同口径从源表核对总额、分期与分类之和。每个相关指标都要带上状态过滤，按主键和状态组合用 SUMIFS 或 COUNTIFS，用 assertions 校验各指标合计等于源表按状态筛选后的合计。报价先排除不合格供应商，再按折扣、运费、并列规则比较合格总价。遇到零分母时只处理该比率，仍要计算比率之外的加减项。绩效按唯一工号关联，先按指定精度舍入再排名，跳号并列可用 1 加严格高于该分数的人数。可用辅助列或中间表保存公式，避免人工排序或抄算。要求排序时在公式后同批提交 `{"op":"sort_range","sheet":"排名","range":"A2:F9","by":[{"column":"E","direction":"desc"},{"column":"A","direction":"asc"}]}`，同分按第二键排序。范围含所有随行列，排除表头和总计。相对引用随行移动，外部来源用绝对范围和主键匹配。只按用户要求固化结果。不要通过删除校验、硬编码答案或比较同一表达式来绕过失败。
