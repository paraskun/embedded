`timescale 1ns / 1ps

module bch(
    input         clk,
    input         rst,
    input  [26:0] dat,
    output        busy,
    output [11:0] bch
    );

    logic [26:0] shr;
    logic [4:0]  cnt;

    assign busy = (cnt != 5'd0);

    lfsr LFSR(
        .clk(clk),
        .rst(rst),
        .run(busy),
        .dat(shr[26]),
        .rem(bch)
    );

    always_ff @(posedge clk) begin
        if (rst)
            shr <= dat;
        else if (busy)
            shr <= {shr[25:0], 1'b0};
    end

    always_ff @(posedge clk) begin
        if (rst)
            cnt  <= 5'd27;
        else if (busy)
            cnt <= cnt - 5'd1;
    end

endmodule